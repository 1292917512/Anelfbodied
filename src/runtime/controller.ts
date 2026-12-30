import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  commandSchema,
  ControlError,
  PROTOCOL,
  terminal,
  capabilities,
  maxLifetimeMs,
  type Cancel,
  type Command,
  type Receipt,
  type ReceiptQuery,
} from '../protocol/schema';
import { Journal, recordKey } from './journal';
import type { ActionDriver, ControlService, ReceiptWait } from './ports';
import { ModelRegistry } from './model-registry';
interface Job {
  owner: string;
  replyId?: string;
  command: Command;
  hash: string;
  receipt: Receipt;
  abort: AbortController;
  deadline?: ReturnType<typeof setTimeout>;
  done: Promise<Receipt>;
  observers: Set<() => void>;
  resolve: (receipt: Receipt) => void;
}

/** Serializes every transport through one cancellation and receipt boundary. */
export class Controller extends EventEmitter implements ControlService {
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  private draining = false;
  private closed = false;
  constructor(
    private readonly driver: ActionDriver,
    private readonly journal: Journal,
    private readonly now = Date.now,
    readonly models = new ModelRegistry(),
  ) {
    super();
  }
  capabilities() {
    return { ...capabilities(), model: this.models.snapshot() };
  }
  /** Reuse the journal deadline on retries so a host-timed command has a stable identity. */
  commandDeadline(owner: string, id: string): number {
    return this.journal.get(owner, id)?.expiresAt ?? this.now() + maxLifetimeMs;
  }
  submit(owner: string, input: unknown, origin?: { replyId: string }): Receipt {
    const command = commandSchema.parse(input);
    const hash = createHash('sha256').update(JSON.stringify(command)).digest('hex');
    const existing = this.journal.get(owner, command.id);
    if (existing) {
      if (existing.hash !== hash)
        throw new ControlError(
          'id_conflict',
          'This command ID already identifies different content',
          409,
        );
      return existing.receipt;
    }
    if (this.closed) throw new ControlError('closing', 'Client is shutting down', 503);
    if (command.expiresAt <= this.now() || command.expiresAt > this.now() + maxLifetimeMs)
      throw new ControlError('expired', 'Command must expire within the next five minutes', 422);
    if (this.journal.fenced(owner, command.session))
      throw new ControlError(
        'session_cancelled',
        'This session was cancelled; use a new session',
        409,
      );
    if (this.jobs.size >= 32) throw new ControlError('queue_full', 'Action queue is full', 429);
    command.commands.forEach((action) => this.models.validate(action));
    const receipt: Receipt = {
      protocol: PROTOCOL,
      id: command.id,
      session: command.session,
      status: 'accepted',
      completed: 0,
      total: command.commands.length,
      results: [],
      updatedAt: this.now(),
    };
    let finish!: (receipt: Receipt) => void;
    const done = new Promise<Receipt>((resolve) => {
      finish = resolve;
    });
    const job: Job = {
      owner,
      replyId: origin?.replyId,
      command,
      hash,
      receipt,
      abort: new AbortController(),
      done,
      observers: new Set(),
      resolve: finish,
    };
    this.journal.put({
      owner,
      hash,
      expiresAt: command.expiresAt,
      receipt,
      steps: command.commands.map((step) => step.action),
    });
    this.jobs.set(recordKey(owner, command.id), job);
    this.queue.push(job);
    // A short-lived command must leave the queue even if the current action
    // is waiting for a human answer for much longer.
    job.deadline = setTimeout(() => {
      if (job.receipt.status === 'accepted')
        this.finish(job, 'cancelled', 'Command expired in queue');
      else job.abort.abort('Command deadline exceeded');
    }, command.expiresAt - this.now());
    this.emit('receipt', structuredClone(receipt), owner);
    void this.drain();
    return structuredClone(receipt);
  }
  get(owner: string, id: string): Receipt | undefined {
    return this.journal.get(owner, id)?.receipt;
  }
  list(owner?: string, query?: ReceiptQuery): Receipt[] {
    return this.journal.list(owner, query);
  }
  get active(): boolean {
    return this.hasWork();
  }
  hasWork(owner?: string): boolean {
    for (const job of this.jobs.values())
      if ((!owner || job.owner === owner) && !terminal(job.receipt)) return true;
    return false;
  }
  /** Report only the current action kind. Its content remains with the submitting owner. */
  get presenting() {
    for (const { receipt, command } of this.jobs.values())
      if (receipt.status === 'running') return command.commands[receipt.completed]?.action;
  }
  async wait(owner: string, id: string, options?: ReceiptWait): Promise<Receipt> {
    options?.signal.throwIfAborted();
    const job = this.jobs.get(recordKey(owner, id));
    if (job && options) {
      const { signal, waitMs } = options;
      if (waitMs > 0 && !terminal(job.receipt)) {
        // Detach timed-out observers immediately, even if the job waits for a long answer.
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            job.observers.delete(done);
            resolve();
          };
          const timer = setTimeout(done, waitMs);
          job.observers.add(done);
          signal.addEventListener('abort', done, { once: true });
        });
        signal.throwIfAborted();
      }
      return structuredClone(job.receipt);
    }
    const receipt = job ? await job.done : this.get(owner, id);
    if (!receipt) throw new ControlError('not_found', 'Command not found', 404);
    return structuredClone(receipt);
  }
  cancel(owner: string, target: Cancel): Promise<Receipt[]> {
    const jobs = [...this.jobs.values()].filter(
      (job) =>
        job.owner === owner &&
        (!target.id || job.command.id === target.id) &&
        (!target.session || job.command.session === target.session),
    );
    return this.cancelJobs(owner, jobs, target.session && !target.id ? [target.session] : []);
  }
  /** Stop the owner's actual jobs, independently of the bounded history view. */
  stopOwner(owner: string): Promise<Receipt[]> {
    const jobs = [...this.jobs.values()].filter(
      (job) => job.owner === owner && !terminal(job.receipt),
    );
    return this.cancelJobs(
      owner,
      jobs,
      jobs.map((job) => job.command.session),
    );
  }
  private async cancelJobs(owner: string, jobs: Job[], sessions: string[]): Promise<Receipt[]> {
    let failure: unknown;
    try {
      if (sessions.length) this.journal.fence(owner, sessions);
    } catch (error) {
      this.closed = true;
      failure = error;
    }
    this.interrupt(jobs, 'Cancelled by controller');
    const receipts = await Promise.all(jobs.map((job) => job.done));
    if (failure) throw failure;
    return receipts;
  }
  async close(): Promise<void> {
    this.closed = true;
    const jobs = [...this.jobs.values()];
    this.interrupt(jobs, 'Client shutting down');
    await Promise.all(jobs.map((job) => job.done));
  }
  private interrupt(jobs: Job[], reason: string) {
    for (const job of jobs) job.abort.abort(reason);
    const queued = jobs.filter((job) => job.receipt.status === 'accepted');
    if (!queued.length) return;
    const now = this.now();
    for (const job of queued) {
      clearTimeout(job.deadline);
      job.receipt.status = 'cancelled';
      job.receipt.updatedAt = now;
    }
    try {
      this.journal.cancelQueued(queued);
    } catch {
      for (const job of queued) this.markUncertain(job);
    }
    // Observers only see the final state after the whole queued group is durable.
    for (const job of queued) {
      this.emit('receipt', structuredClone(job.receipt), job.owner);
      this.settle(job);
    }
  }
  private markUncertain(job: Job) {
    job.receipt.status = 'unknown';
    job.receipt.detail = 'Receipt could not be persisted';
    this.closed = true;
    this.journal.markUncertain(job.owner, job.receipt);
  }
  private publish(job: Job): void {
    job.receipt.updatedAt = this.now();
    this.journal.put({
      owner: job.owner,
      hash: job.hash,
      expiresAt: job.command.expiresAt,
      steps: job.command.commands.map((step) => step.action),
      receipt: job.receipt,
    });
    this.emit('receipt', structuredClone(job.receipt), job.owner);
  }
  private finish(job: Job, status: Receipt['status'], detail?: string): void {
    if (terminal(job.receipt)) return;
    clearTimeout(job.deadline);
    job.receipt.status = status;
    if (status === 'cancelled' && job.abort.signal.reason === 'Command deadline exceeded')
      detail = 'Command deadline exceeded';
    if (detail) job.receipt.detail = detail.slice(0, 500);
    try {
      this.publish(job);
    } catch {
      this.markUncertain(job);
      this.emit('receipt', structuredClone(job.receipt), job.owner);
    }
    this.settle(job);
  }
  private settle(job: Job) {
    this.jobs.delete(recordKey(job.owner, job.command.id));
    const queued = this.queue.indexOf(job);
    if (queued >= 0) this.queue.splice(queued, 1);
    job.resolve(structuredClone(job.receipt));
    for (const notify of job.observers) notify();
  }
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        if (terminal(job.receipt)) continue;
        if (this.closed) {
          this.finish(job, 'cancelled', 'Client stopped accepting work');
          continue;
        }
        if (job.command.expiresAt <= this.now()) {
          this.finish(job, 'cancelled', 'Command expired in queue');
          continue;
        }
        try {
          job.receipt.status = 'running';
          this.publish(job);
          for (const action of job.command.commands) {
            if (job.abort.signal.aborted) break;
            try {
              this.models.validate(action);
            } catch (error) {
              const detail = error instanceof Error ? error.message : 'Model unavailable';
              job.receipt.results.push({ outcome: 'failed', detail });
              this.finish(job, 'failed', detail);
              break;
            }
            const result = await this.driver.execute(action, job.abort.signal, job.replyId);
            job.receipt.results.push(result);
            if (result.outcome === 'completed') {
              job.receipt.completed++;
              // The last result and the terminal status belong in one durable receipt.
              if (job.receipt.completed < job.receipt.total) this.publish(job);
            } else {
              this.finish(job, result.outcome, result.detail);
              break;
            }
          }
          this.finish(job, job.receipt.completed === job.receipt.total ? 'completed' : 'cancelled');
        } catch (error) {
          this.finish(job, 'unknown', error instanceof Error ? error.message : 'Execution failed');
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
