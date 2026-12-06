/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, max-nested-callbacks, unicorn/no-await-expression-member */

// BindAddress in rega.conf: the HTTP server (HttpListenerPort, 8183) and the
// XML-RPC server (XmlRpcServerPort, 31999) of ReGaHss listen at all addresses
// by default. With BindAddress they listen at one IPv4 address only, e.g.
// 127.0.0.1 to make them reachable only from the same host (the WebUI and the
// remote script and XML-RPC access via lighttpd and the interface processes
// connect via 127.0.0.1). An invalid address falls back to 127.0.0.1, and with
// another address the interface processes get it for their events.
// see https://github.com/OpenCCU/OpenCCU/issues/598

const net = require('node:net');
const os = require('node:os');
const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    regaInstance,
    waitForRega,
    requireRegaVersion,
    ReGaInstance
} = require('../lib/helper.js');
const {
    createSysvars, createProgram, value, until, increment
} = require('../lib/script-helpers.js');

require('should');

// an IPv4 address of this host other than a loopback address (null: none)
const otherAddress = (() => {
    for (const addresses of Object.values(os.networkInterfaces())) {
        for (const address of addresses) {
            if ((address.family === 'IPv4' || address.family === 4) && !address.internal) {
                return address.address;
            }
        }
    }

    return null;
})();

// whether a TCP connection to address:port is accepted
const reachable = (address, port) => new Promise(resolve => {
    const socket = net.createConnection({host: address, port, timeout: 3000});
    socket.once('connect', () => {
        socket.destroy();
        resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
        socket.destroy();
        resolve(false);
    });
});

const escape = text => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    describe('BindAddress=127.0.0.1', function () {
        initTest({sim: true, config: {BindAddress: '127.0.0.1'}});

        describe('HTTP and XML-RPC server', function () {
            // added in ReGaHss R1.00.0388.0282
            before(function () {
                requireRegaVersion(this, 'R1.00.0388.0282');
            });

            it('should listen at 127.0.0.1', async function () {
                // (each probe of a connection can take up to 3 s)
                this.timeout(15_000);
                const {ports} = regaInstance();
                (await reachable('127.0.0.1', ports.http)).should.be.true('HTTP server not reachable via 127.0.0.1');
                (await reachable('127.0.0.1', ports.xmlrpc)).should.be.true('XML-RPC server not reachable via 127.0.0.1');
            });

            it('should not listen at the other addresses of the host', async function () {
                this.timeout(15_000);
                if (!otherAddress) {
                    this.skip();
                }

                const {ports} = regaInstance();
                (await reachable(otherAddress, ports.http)).should.be.false('HTTP server reachable via ' + otherAddress);
                (await reachable(otherAddress, ports.xmlrpc)).should.be.false('XML-RPC server reachable via ' + otherAddress);
            });

            it('should log the address and port of the XML-RPC server', async function () {
                this.timeout(15_000);
                const {ports} = regaInstance();
                await waitForRega(new RegExp(String.raw`bindAndListen to port=${ports.xmlrpc} address=127\.0\.0\.1`), {timeout: 10_000});
            });

            it('should still receive the events of the interface processes', async function () {
                this.timeout(30_000);
                await createSysvars({'BA Key': 'number'});
                await createProgram({
                    name: 'BA Key',
                    rules: [{conditions: [[{datapoint: 'BidCos-RF.BidCoS-RF:40.PRESS_SHORT', value: true, trigger: 'update'}]], destinations: [increment('BA Key')]}]
                });
                await simulator().interface('BidCos-RF').event('BidCoS-RF:40', 'PRESS_SHORT', true);
                await until(() => value('BA Key'), '1.000000');
            });
        });

        cleanupTest();
    });

    describe('other values of BindAddress', function () {
        // added in ReGaHss R1.00.0388.0282
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0282');
        });

        // starts a ReGaHss instance with the given rega.conf settings, runs fn
        // with it and its log line of the started HTTP server and stops it
        async function withInstance(name, config, fn) {
            const instance = new ReGaInstance({name, config});
            await instance.start({testFile: __filename});
            try {
                const started = await instance.ready();
                await instance.waitFor(/ReGa entering normal operation/, {timeout: 60_000});
                await fn(instance, started);
            } finally {
                await instance.stop();
            }
        }

        it('should listen at all addresses without BindAddress (as before)', async function () {
            this.timeout(120_000);
            if (!otherAddress) {
                this.skip();
            }

            await withInstance('bind-address-none', {}, async (instance, started) => {
                started.should.match(new RegExp(String.raw`HTTP server started successfully \(\d+ workers, address 0\.0\.0\.0, port ${instance.ports.http}\)`));
                (await reachable('127.0.0.1', instance.ports.http)).should.be.true();
                (await reachable(otherAddress, instance.ports.http)).should.be.true('HTTP server not reachable via ' + otherAddress);
                (await reachable(otherAddress, instance.ports.xmlrpc)).should.be.true('XML-RPC server not reachable via ' + otherAddress);
            });
        });

        it('should report an invalid BindAddress and listen at 127.0.0.1 instead', async function () {
            this.timeout(120_000);
            await withInstance('bind-address-invalid', {BindAddress: 'no.address'}, async (instance, started) => {
                // (the address and port of both servers in the log)
                started.should.match(new RegExp(String.raw`HTTP server started successfully \(\d+ workers, address 127\.0\.0\.1, port ${instance.ports.http}\)`));
                await instance.waitFor(new RegExp(String.raw`bindAndListen to port=${instance.ports.xmlrpc} address=127\.0\.0\.1`), {timeout: 10_000});
                await instance.waitFor(/ERROR: invalid BindAddress 'no\.address' \(no IPv4 address\), using 127\.0\.0\.1/, {timeout: 5000});
                (await reachable('127.0.0.1', instance.ports.http)).should.be.true('HTTP server not reachable via 127.0.0.1');
                (await reachable('127.0.0.1', instance.ports.xmlrpc)).should.be.true('XML-RPC server not reachable via 127.0.0.1');
                if (otherAddress) {
                    (await reachable(otherAddress, instance.ports.http)).should.be.false('HTTP server reachable via ' + otherAddress);
                    (await reachable(otherAddress, instance.ports.xmlrpc)).should.be.false('XML-RPC server reachable via ' + otherAddress);
                }
            });
        });

        it('should give the interface processes another BindAddress for their events', async function () {
            this.timeout(120_000);
            if (!otherAddress) {
                this.skip();
            }

            await withInstance('bind-address-other', {BindAddress: otherAddress}, async instance => {
                (await reachable(otherAddress, instance.ports.xmlrpc)).should.be.true('XML-RPC server not reachable via ' + otherAddress);
                (await reachable('127.0.0.1', instance.ports.xmlrpc)).should.be.false('XML-RPC server reachable via 127.0.0.1');
                // (the URL of the events in the init of the interface processes)
                await instance.waitFor(new RegExp(String.raw`XMLRPC 'init'.*"xmlrpc_bin://${escape(otherAddress)}:${instance.ports.xmlrpc}"`), {timeout: 30_000});
            });
        });
    });
});
