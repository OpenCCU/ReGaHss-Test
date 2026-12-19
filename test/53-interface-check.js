/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, max-nested-callbacks */

// InterfaceCheckInterval in rega.conf: ReGaHss registers at the interface
// processes (init) at its start. An interface process forgets this
// registration when it is restarted (rfd and hs485d do not save their
// clients) or when it gives up sending its events to ReGaHss (rfd and hs485d
// after 10 failed attempts), and ReGaHss then gets no event of its devices
// any more (e.g. a service message "communication disturbed" stays) until it
// is restarted. ReGaHss now pings the interface processes every
// InterfaceCheckInterval seconds (default 60, 0: no check) and registers again
// at one that did not answer once it answers again, or that stopped sending
// the PONG events to its pings.
// see https://github.com/orgs/OpenCCU/discussions/4932

const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    waitForRega,
    waitForSim,
    requireRegaVersion
} = require('../lib/helper.js');
const {
    sleep, createSysvars, createProgram, value, until, increment
} = require('../lib/script-helpers.js');

require('should');

const rfd = () => simulator().interface('BidCos-RF');

// number of calls of a method by ReGaHss at an interface (null: all) during fn()
async function countCalls(name, method, fn) {
    let count = 0;
    const listener = ({interface: iface, method: called}) => {
        if ((name === null || iface === name) && called === method) {
            count++;
        }
    };

    simulator().on('call', listener);
    try {
        await fn();
    } finally {
        simulator().off('call', listener);
    }

    return count;
}

// sends a key press of BidCoS-RF:40 and waits until its program counted it
async function pressAndCount(expected) {
    await rfd().event('BidCoS-RF:40', 'PRESS_SHORT', true);
    await until(() => value('IC Key'), expected);
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    describe('InterfaceCheckInterval=2', function () {
        initTest({sim: true, config: {InterfaceCheckInterval: '2'}});

        describe('check of the interfaces', function () {
            // added in ReGaHss R1.00.0388.0288
            before(function () {
                requireRegaVersion(this, 'R1.00.0388.0288');
            });

            it('should ping the interfaces with its caller ID', async function () {
                this.timeout(20_000);
                await waitForSim(/rpc rfd < ping \["ReGaHss#\d+"]/, {timeout: 15_000});
                await waitForSim(/rpc hmip < ping \["ReGaHss#\d+"]/, {timeout: 15_000});
                await waitForSim(/rpc virtual < ping \["ReGaHss#\d+"]/, {timeout: 15_000});
            });

            it('should notice the PONG events of the interfaces', async function () {
                this.timeout(20_000);
                await waitForRega(/interface=BidCos-RF answers the pings with PONG events/, {timeout: 15_000});
                await waitForRega(/interface=HmIP-RF answers the pings with PONG events/, {timeout: 15_000});
            });

            it('should get the events of the interfaces', async function () {
                this.timeout(30_000);
                await createSysvars({'IC Key': 'number'});
                await createProgram({
                    name: 'IC Key',
                    rules: [{conditions: [[{datapoint: 'BidCos-RF.BidCoS-RF:40.PRESS_SHORT', value: true, trigger: 'update'}]], destinations: [increment('IC Key')]}]
                });
                await pressAndCount('1.000000');
            });

            it('should register again at an interface which dropped its registration', async function () {
                this.timeout(30_000);
                rfd().dropRegistrations();
                await rfd().event('BidCoS-RF:40', 'PRESS_SHORT', true).should.be.rejectedWith(/not registered/);
                // (two pings without PONG, i.e. after 4 to 6 s)
                await waitForSim(/rpc rfd < init \["xmlrpc_bin:\/\/127\.0\.0\.1:\d+","\d+"]/, {buffered: false, timeout: 20_000});
                await waitForRega(/interface=BidCos-RF did not send the PONG event to the last 2 pings/, {timeout: 5000});
                await waitForRega(/registered again at interface=BidCos-RF/, {timeout: 5000});
            });

            it('should get the events of that interface again', async function () {
                this.timeout(30_000);
                await pressAndCount('2.000000');
            });

            it('should register again at a restarted interface which lost the registration', async function () {
                this.timeout(60_000);
                const restarted = rfd().restart({downtime: 5000, keepRegistration: false});
                await waitForRega(/interface=BidCos-RF does not answer \(ping\), registering again once it answers/, {timeout: 15_000});
                await restarted;
                await waitForSim(/rpc rfd < init \["xmlrpc_bin:\/\/127\.0\.0\.1:\d+","\d+"]/, {timeout: 15_000});
                await waitForRega(/interface=BidCos-RF answers again \(ping\)/, {timeout: 5000});
            });

            it('should get the events of the restarted interface again', async function () {
                this.timeout(30_000);
                await pressAndCount('3.000000');
            });

            it('should register only once at an interface which stopped sending PONG events', async function () {
                this.timeout(60_000);
                const virtual = simulator().interface('VirtualDevices');
                const inits = await countCalls('VirtualDevices', 'init', async () => {
                    virtual.pong = false;
                    virtual.dropRegistrations();
                    await waitForRega(/registered again at interface=VirtualDevices/, {timeout: 20_000});
                    // (another 5 checks without PONG)
                    await sleep(10_000);
                });
                inits.should.equal(1);
                (virtual.interfaceId === null).should.be.false();
            });
        });

        cleanupTest();
    });

    describe('InterfaceCheckInterval=0', function () {
        initTest({sim: true, config: {InterfaceCheckInterval: '0'}});

        describe('no check of the interfaces', function () {
            // added in ReGaHss R1.00.0388.0288
            before(function () {
                requireRegaVersion(this, 'R1.00.0388.0288');
            });

            it('should log that the check is disabled', async function () {
                this.timeout(20_000);
                await waitForRega(/interface check disabled \(InterfaceCheckInterval=0\)/, {timeout: 15_000});
            });

            it('should not ping the interfaces', async function () {
                this.timeout(20_000);
                const pings = await countCalls(null, 'ping', () => sleep(5000));
                pings.should.equal(0);
            });
        });

        cleanupTest();
    });
});
