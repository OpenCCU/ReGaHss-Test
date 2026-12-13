/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop */

// ValueChangeTimestamp()/ValueChangeTimestampSeconds() of a data point: the
// time of the last change of its value, i.e. since when it has its current
// value. Unlike Timestamp() it does not move when the same value is written
// again (e.g. cyclic status messages of a device or a script setting a system
// variable again), and unlike LastChangeTimestamp() (the time the previous
// value was last written) it is the time of the change itself. The first
// value of a data point (e.g. the value of a system variable restored at the
// start of ReGaHss) is no change: until the value changes, it is 0.

const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    fixtureDevice,
    requireRegaVersion
} = require('../lib/helper.js');
const {exec, createSysvars, until} = require('../lib/script-helpers.js');

require('should');

const sleep = ms => new Promise(resolve => {
    setTimeout(resolve, ms);
});

// (the timestamps have a resolution of one second)
const nextSecond = () => sleep(1100);

// the timestamps of an object as "Timestamp|LastChange|ValueChange" (seconds),
// plus whether ValueChangeTimestamp() and ValueChangeTimestampSeconds() match
const timestamps = async object => {
    const output = await exec(`object o = ${object};
Write(o.TimestampSeconds() # "|" # o.LastChangeTimestampSeconds() # "|" # o.ValueChangeTimestampSeconds() # "|" # (o.ValueChangeTimestamp().ToInteger() == o.ValueChangeTimestampSeconds()));`);
    const [timestamp, lastChange, valueChange, match] = output.split('|');
    match.should.equal('true', 'ValueChangeTimestamp() differs from ValueChangeTimestampSeconds(): ' + output);
    return {timestamp: Number(timestamp), lastChange: Number(lastChange), valueChange: Number(valueChange)};
};

const sysvar = name => `dom.GetObject(ID_SYSTEM_VARIABLES).Get(${JSON.stringify(name)})`;

const contact = '0000D3C98C9233';
const state = `dom.GetObject("HmIP-RF.${contact}:1.STATE")`;
const hmip = () => simulator().interface('HmIP-RF');

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: true});

    // added in ReGaHss R1.00.0388.0286
    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0286');
    });

    describe('system variables', function () {
        it('should have no value change time after the start (restored values)', async function () {
            const output = await exec(`string id;
foreach (id, dom.GetObject(ID_SYSTEM_VARIABLES).EnumUsedIDs()) {
  object o = dom.GetObject(id);
  WriteLine(o.Name() # "|" # o.TimestampSeconds() # "|" # o.ValueChangeTimestampSeconds());
}`);
            const lines = output.trim().split(/\r?\n/).map(line => line.split('|'));
            lines.length.should.be.above(0);
            // (also for the variables which got a value at the start, e.g.
            // ${sysVarPresence}, which is set twice)
            lines.filter(([, timestamp]) => Number(timestamp) > 0).length.should.be.above(0);
            for (const [name, , valueChange] of lines) {
                valueChange.should.equal('0', name);
            }
        });

        it('should have no value change time for a new variable before its value changes', async function () {
            await createSysvars({'VCT Number': 'number'});
            const created = await timestamps(sysvar('VCT Number'));
            created.valueChange.should.equal(0);
            await nextSecond();
            await exec(`${sysvar('VCT Number')}.State(0);`);
            const {timestamp, valueChange} = await timestamps(sysvar('VCT Number'));
            timestamp.should.be.above(0);
            valueChange.should.equal(0);
        });

        it('should set the value change time on a change of the value', async function () {
            await nextSecond();
            await exec(`${sysvar('VCT Number')}.State(1);`);
            const {timestamp, valueChange} = await timestamps(sysvar('VCT Number'));
            valueChange.should.equal(timestamp);
        });

        it('should keep the value change time when the same value is written again', async function () {
            this.timeout(10_000);
            const changed = await timestamps(sysvar('VCT Number'));
            for (let index = 0; index < 2; index++) {
                await nextSecond();
                await exec(`${sysvar('VCT Number')}.State(1);`);
                const {timestamp, valueChange} = await timestamps(sysvar('VCT Number'));
                timestamp.should.be.above(changed.timestamp);
                valueChange.should.equal(changed.valueChange);
            }
        });

        it('should set the value change time on the next change, while LastChangeTimestamp() is the last write of the old value', async function () {
            const before = await timestamps(sysvar('VCT Number'));
            await nextSecond();
            await exec(`${sysvar('VCT Number')}.State(2);`);
            const {timestamp, lastChange, valueChange} = await timestamps(sysvar('VCT Number'));
            valueChange.should.equal(timestamp);
            valueChange.should.be.above(before.valueChange);
            lastChange.should.equal(before.timestamp);
        });

        it('should return the time of the change as time value (ValueChangeTimestamp())', async function () {
            await createSysvars({'VCT Bool': 'bool'});
            await nextSecond();
            await exec(`${sysvar('VCT Bool')}.State(true);`);
            const output = await exec(`object o = ${sysvar('VCT Bool')}; Write(o.ValueChangeTimestamp() == o.Timestamp());`);
            output.should.equal('true');
        });
    });

    describe('device data points', function () {
        it('should create the HmIP contact', async function () {
            this.timeout(30_000);
            const result = await hmip().addDevices(fixtureDevice('HmIP-RF', contact));
            result.should.equal('');
            await until(() => exec(`Write(${state}.IsTypeOf(OT_DP));`), 'true', 20_000);
        });

        it('should set the value change time on a changed event and keep it on cyclic events with the same value', async function () {
            this.timeout(30_000);
            await hmip().event(contact + ':1', 'STATE', 0);
            await until(() => exec(`Write(${state}.Value());`), '0');
            await nextSecond();
            await hmip().event(contact + ':1', 'STATE', 1);
            await until(() => exec(`Write(${state}.Value());`), '1');
            const opened = await timestamps(state);
            opened.valueChange.should.equal(opened.timestamp);
            for (let index = 0; index < 2; index++) {
                await nextSecond();
                const previous = await timestamps(state);
                await hmip().event(contact + ':1', 'STATE', 1);
                await until(async () => {
                    const {timestamp} = await timestamps(state);
                    return timestamp > previous.timestamp;
                }, true);
                const {valueChange} = await timestamps(state);
                valueChange.should.equal(opened.valueChange);
            }
        });
    });

    cleanupTest();
});
