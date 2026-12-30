import type { ElectronApplication } from '@playwright/test';
import type { IncomingMessage } from 'node:http';
import type { Server } from 'node:net';

/** Run the real host, clipboard handler and TLS stack without opening any network port off-device. */
export async function loopbackAdapter(app: ElectronApplication) {
  const adapter = { host: '10.254.249.254', peer: '10.254.249.253', port: 46188 };
  await app.evaluate(({ clipboard }, adapter) => {
    if (process.env.EMBODIED_TEST !== '1') throw new Error('Expected isolated Electron host');
    const os = process.getBuiltinModule('node:os');
    const net = process.getBuiltinModule('node:net');
    const modules = process.getBuiltinModule('node:module');
    if (
      Object.values(os.networkInterfaces())
        .flat()
        .some((row) => row?.address === adapter.host)
    )
      throw new Error('Test address conflicts with a live adapter');
    const listen = net.Server.prototype.listen;
    // Intercept before publishing the fake interface. All new sockets are loopback-only.
    Reflect.set(
      net.Server.prototype,
      'listen',
      function (this: Server, port: number, host: string, ready: () => void) {
        if (host !== adapter.host || port !== adapter.port) throw new Error('Unexpected test bind');
        this.prependListener('request', (req: IncomingMessage) => {
          req.headers.host = adapter.host + ':' + port;
          Object.defineProperty(req.socket, 'remoteAddress', {
            configurable: true,
            value: Reflect.get(globalThis, 'otherDevice') ? '10.254.249.252' : adapter.peer,
          });
        });
        return Reflect.apply(listen, this, [
          0,
          '127.0.0.1',
          () => {
            const actual = this.address();
            if (!actual || typeof actual === 'string' || actual.address !== '127.0.0.1')
              throw new Error('Loopback expected');
            Reflect.set(globalThis, 'testPort', actual.port);
            ready();
          },
        ]);
      },
    );
    Reflect.set(os, 'networkInterfaces', () =>
      Reflect.get(globalThis, 'offlineAdapter')
        ? {}
        : {
            fixture: [{ family: 'IPv4', address: adapter.host, internal: false }],
          },
    );
    modules.syncBuiltinESMExports();
    clipboard.writeText = async (value) => {
      Reflect.set(globalThis, 'testAddress', value);
    };
  }, adapter);
  return adapter;
}
