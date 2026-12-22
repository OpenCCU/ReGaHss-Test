/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, max-nested-callbacks */

// InterfaceCheckInterval in rega.conf: ReGaHss registers at the interface
// processes (init) at its start. An interface process forgets this
// registration when it gives up sending its events to ReGaHss (rfd and hs485d
// after 10 failed attempts, which then also do not restore it after their own
// restart from /var/<name>.handlers) or when it is restarted without the
// registration, and ReGaHss then gets no event of its devices any more (e.g.
// a service message "communication disturbed" stays) until it is restarted.
// ReGaHss now pings the interface processes every
// InterfaceCheckInterval seconds (default 60, 0: no check) and registers again
// at one that did not answer once it answers again, or that stopped sending
// the PONG events to its pings.
// see https://github.com/orgs/OpenCCU/discussions/4932
// Since R1.00.0388.0289 it also registers again at one that answers the pings
// but never sent a PONG event, as it may have forgotten ReGaHss before the
// first ping: after 5 pings, then after 10 and 20 further ones, but not more
// often, as it may also not support PONG events.
// see https://github.com/OpenCCU/OpenCCU/issues/4796

const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    waitForRega,
    waitForSim,
    fixtureDevice,
    requireRegaVersion
} = require('../lib/helper.js');
const {
    sleep, exec, createSysvars, createProgram, set, value, until, increment
} = require('../lib/script-helpers.js');

require('should');

const rfd = () => simulator().interface('BidCos-RF');
const hmip = () => simulator().interface('HmIP-RF');

// HmIP-PS of the fixtures (maintenance channel with UNREACH and CONFIG_PENDING)
const actor = '000213C990986A';

// value and EventTimestampSeconds() of a datapoint of the maintenance channel of the actor
const maintenance = key => exec(`object dp = dom.GetObject("HmIP-RF.${actor}:0.${key}"); if (dp) { Write(dp.Value() # "|" # dp.EventTimestampSeconds()); } else { Write("missing"); }`);

// value of a datapoint of the maintenance channel of the actor
async function maintenanceValue(key) {
    const result = await maintenance(key);
    return result.split('|')[0];
}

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
                // (ReGaHss activates new programs asynchronously, thus the key press is
                // repeated until the program counted it, and the counter is reset once
                // presses still being processed are counted)
                await until(async () => {
                    await rfd().event('BidCoS-RF:40', 'PRESS_SHORT', true);
                    await sleep(200);
                    const count = await value('IC Key');
                    return count === '0.000000' ? 'inactive' : 'active';
                }, 'active');
                await sleep(1000);
                await set('IC Key', 0);
                await until(() => value('IC Key'), '0.000000');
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

            it('should create a device of the HmIP-RF interface', async function () {
                this.timeout(30_000);
                await hmip().addDevices(fixtureDevice('HmIP-RF', actor));
                await until(async () => {
                    const result = await maintenance('UNREACH');
                    return result !== 'missing';
                }, true, 20_000);
            });

            it('should take the maintenance values of the events', async function () {
                this.timeout(30_000);
                await hmip().event(actor + ':0', 'CONFIG_PENDING', false);
                await hmip().event(actor + ':0', 'UNREACH', true);
                await until(() => maintenanceValue('UNREACH'), 'true');
                const pending = await maintenanceValue('CONFIG_PENDING');
                pending.should.equal('false');
            });

            let configPending;
            it('should take the maintenance values changed while it was not registered', async function () {
                this.timeout(60_000);
                configPending = await maintenance('CONFIG_PENDING');
                hmip().dropRegistrations();
                // (the device is reachable again, the event is lost)
                hmip().setDeviceValue(actor + ':0', 'UNREACH', false, false);
                await waitForRega(/registered again at interface=HmIP-RF/, {timeout: 20_000});
                await waitForRega(new RegExp('value of ' + actor + String.raw`:0\.UNREACH changed while ReGaHss was not registered`), {timeout: 10_000});
                await waitForRega(/interface=HmIP-RF: 1 values of the maintenance channels changed while ReGaHss was not registered/, {timeout: 10_000});
                await until(() => maintenanceValue('UNREACH'), 'false');
            });

            it('should not set the unchanged maintenance values again', async function () {
                const result = await maintenance('CONFIG_PENDING');
                result.should.equal(configPending);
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

    describe('InterfaceCheckInterval=1, no PONG event since the start', function () {
        initTest({sim: true, pong: false, config: {InterfaceCheckInterval: '1'}});

        describe('check of the interfaces', function () {
            // added in ReGaHss R1.00.0388.0289
            before(function () {
                requireRegaVersion(this, 'R1.00.0388.0289');
            });

            it('should register again at an interface which forgot it before the first PONG event', async function () {
                this.timeout(60_000);
                hmip().dropRegistrations();
                await hmip().event('CENTRAL', 'PONG', 'test').should.be.rejectedWith(/not registered/);
                // (it would send the PONG events to a registered ReGaHss)
                hmip().pong = true;
                await waitForRega(/interface=HmIP-RF answers the pings, but did not send a PONG event to the last 5 pings/, {timeout: 30_000});
                await waitForRega(/registered again at interface=HmIP-RF/, {timeout: 5000});
            });

            it('should get the events of that interface again', async function () {
                this.timeout(30_000);
                await waitForRega(/interface=HmIP-RF answers the pings with PONG events/, {timeout: 15_000});
                (hmip().interfaceId === null).should.be.false();
            });

            it('should not register there again once it sends PONG events', async function () {
                this.timeout(30_000);
                const inits = await countCalls('HmIP-RF', 'init', () => sleep(8000));
                inits.should.equal(0);
            });

            it('should give up after 3 registrations at an interface without PONG events', async function () {
                this.timeout(120_000);
                await waitForRega(/interface=VirtualDevices answers the pings, but did not send a PONG event to the last 5 pings/, {timeout: 30_000});
                await waitForRega(/interface=VirtualDevices answers the pings, but did not send a PONG event to the last 10 pings/, {timeout: 30_000});
                await waitForRega(/interface=VirtualDevices answers the pings, but did not send a PONG event to the last 20 pings/, {timeout: 60_000});
                await sleep(1000);
                const inits = await countCalls('VirtualDevices', 'init', () => sleep(8000));
                inits.should.equal(0);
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
