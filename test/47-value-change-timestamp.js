/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop */

// ValueChangeTimestamp()/ValueChangeTimestampSeconds() of a data point: the
// time of the last change of its value, i.e. since when it has its current
// value. Unlike Timestamp() it does not move when the same value is written
// again (e.g. cyclic status messages of a device or a script setting a system
// variable again), and unlike LastChangeTimestamp() (the time the previous
// value was last written) it is the time of the change itself. A change of an
// unknown value is no change, so it stays 0 until the value changes: the first
// value of a data point (e.g. the value of a system variable restored at the
// start of ReGaHss) and, for a device data point, every value before the first
// value reported by its interface (event), e.g. a value read by getValue after
// a reboot, which may be a default of the interface process.
//
// EventTimestamp()/EventTimestampSeconds(): the time of the last value
// reported by the interface (event), 0 as long as none was reported since the
// start (e.g. for a "pending" state of device values after a reboot), always 0
// for system variables.
//
// Alarm variables: their value is not saved, they start as not triggered
// (false) after the start of ReGaHss and when they are created, so that their
// first trigger is a value change (OpenCCU/OpenCCU#4901). Up to
// R1.00.0388.0286 their value was an empty string until the first trigger, so
// LastValue() and ValueChangeTimestamp() stayed empty/0 after it.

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

// the timestamps of an object (seconds), checking that the time values of
// ValueChangeTimestamp() and EventTimestamp() match their seconds
const timestamps = async object => {
    const output = await exec(`object o = ${object};
Write(o.TimestampSeconds() # "|" # o.LastChangeTimestampSeconds() # "|" # o.ValueChangeTimestampSeconds() # "|" # o.EventTimestampSeconds() # "|" # (o.ValueChangeTimestamp().ToInteger() == o.ValueChangeTimestampSeconds()) # "|" # (o.EventTimestamp().ToInteger() == o.EventTimestampSeconds()));`);
    const [timestamp, lastChange, valueChange, event, valueChangeMatch, eventMatch] = output.split('|');
    valueChangeMatch.should.equal('true', 'ValueChangeTimestamp() differs from ValueChangeTimestampSeconds(): ' + output);
    eventMatch.should.equal('true', 'EventTimestamp() differs from EventTimestampSeconds(): ' + output);
    return {
        timestamp: Number(timestamp), lastChange: Number(lastChange), valueChange: Number(valueChange), event: Number(event)
    };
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
  WriteLine(o.Name() # "|" # o.TimestampSeconds() # "|" # o.ValueChangeTimestampSeconds() # "|" # o.EventTimestampSeconds());
}`);
            const lines = output.trim().split(/\r?\n/).map(line => line.split('|'));
            lines.length.should.be.above(0);
            // (also for the variables which got a value at the start, e.g.
            // ${sysVarPresence}, which is set twice)
            lines.filter(([, timestamp]) => Number(timestamp) > 0).length.should.be.above(0);
            for (const [name, , valueChange, event] of lines) {
                valueChange.should.equal('0', name);
                event.should.equal('0', name);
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
            const {timestamp, valueChange, event} = await timestamps(sysvar('VCT Number'));
            valueChange.should.equal(timestamp);
            // (no interface)
            event.should.equal(0);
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

    describe('alarm variables', function () {
        // fixed in ReGaHss R1.00.0388.0287
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0287');
        });

        // value, type of the value (1: boolean), last value and alarm state
        const alarmValue = object => exec(`object o = ${object}; Write(o.Value() # "|" # o.Value().VarType() # "|" # o.LastValue() # "|" # o.AlState());`);
        // triggers an alarm, waiting until its state is set
        const trigger = async object => {
            await exec(`${object}.State(true);`);
            await until(() => exec(`Write(${object}.AlState());`), '1');
        };

        let started;

        it('should start an alarm variable of the regadom as not triggered', async function () {
            const output = await alarmValue(sysvar('VarAlarm1'));
            output.should.equal('false|1||0');
            started = await timestamps(sysvar('VarAlarm1'));
            started.timestamp.should.be.above(0);
            started.valueChange.should.equal(0);
        });

        it('should set the value change time on the first trigger after the start', async function () {
            await nextSecond();
            await trigger(sysvar('VarAlarm1'));
            const output = await alarmValue(sysvar('VarAlarm1'));
            output.should.equal('true|1|false|1');
            const {timestamp, lastChange, valueChange} = await timestamps(sysvar('VarAlarm1'));
            valueChange.should.equal(timestamp);
            valueChange.should.be.above(started.timestamp);
            // (the last write of "not triggered", i.e. the start)
            lastChange.should.equal(started.timestamp);
        });

        it('should set the value change time on the receipt', async function () {
            const triggered = await timestamps(sysvar('VarAlarm1'));
            await nextSecond();
            await exec(`${sysvar('VarAlarm1')}.AlReceipt();`);
            const output = await alarmValue(sysvar('VarAlarm1'));
            output.should.equal('false|1|true|2');
            const {timestamp, valueChange} = await timestamps(sysvar('VarAlarm1'));
            valueChange.should.equal(timestamp);
            valueChange.should.be.above(triggered.valueChange);
        });

        it('should create a new alarm variable as not triggered', async function () {
            // (like ::SaveSysVar in /www/rega/esp/system.fn)
            await exec(`object sv = dom.CreateObject(OT_ALARMDP);
sv.Name("VCT Alarm");
sv.AlSetBinaryCondition();
dom.GetObject(ID_SYSTEM_VARIABLES).Add(sv.ID());
sv.ValueType(ivtBinary);
sv.ValueSubType(istAlarm);
sv.AlType(atSystem);
sv.AlArm(true);`);
            const output = await alarmValue(sysvar('VCT Alarm'));
            output.should.equal('false|1||0');
            const {timestamp, valueChange} = await timestamps(sysvar('VCT Alarm'));
            timestamp.should.be.above(0);
            valueChange.should.equal(0);
        });

        it('should set the value change time on the first trigger of a new alarm variable', async function () {
            const created = await timestamps(sysvar('VCT Alarm'));
            await nextSecond();
            await trigger(sysvar('VCT Alarm'));
            const output = await alarmValue(sysvar('VCT Alarm'));
            output.should.equal('true|1|false|1');
            const {timestamp, lastChange, valueChange} = await timestamps(sysvar('VCT Alarm'));
            valueChange.should.equal(timestamp);
            lastChange.should.equal(created.timestamp);
        });
    });

    describe('device data points', function () {
        // the value of the simulated interface without an event (getValue)
        const setInterfaceValue = value => hmip().setDeviceValue(contact + ':1', 'STATE', value, false);
        // an event of the contact, waiting until ReGaHss has processed it
        const event = async value => {
            const before = await timestamps(state);
            await hmip().event(contact + ':1', 'STATE', value);
            await until(async () => {
                const {event} = await timestamps(state);
                return event > before.event;
            }, true);
            return timestamps(state);
        };

        it('should create the HmIP contact', async function () {
            this.timeout(30_000);
            const result = await hmip().addDevices(fixtureDevice('HmIP-RF', contact));
            result.should.equal('');
            await until(() => exec(`Write(${state}.IsTypeOf(OT_DP));`), 'true', 20_000);
        });

        it('should have no event time and no value change time for a value read by getValue', async function () {
            setInterfaceValue(0);
            const output = await exec(`Write(${state}.State());`);
            output.should.equal('0');
            const {timestamp, valueChange, event} = await timestamps(state);
            timestamp.should.be.above(0);
            event.should.equal(0);
            valueChange.should.equal(0);
        });

        it('should set the event time, but no value change time, on the first event with another value than the one read', async function () {
            this.timeout(10_000);
            await nextSecond();
            const reported = await event(1);
            reported.event.should.equal(reported.timestamp);
            reported.valueChange.should.equal(0);
        });

        it('should keep the value change time at 0 on cyclic events with the same value', async function () {
            this.timeout(10_000);
            await nextSecond();
            const cyclic = await event(1);
            cyclic.event.should.equal(cyclic.timestamp);
            cyclic.valueChange.should.equal(0);
        });

        it('should set the value change time on a changed event', async function () {
            this.timeout(10_000);
            await nextSecond();
            const changed = await event(0);
            changed.valueChange.should.equal(changed.timestamp);
            changed.event.should.equal(changed.timestamp);
        });

        it('should keep the value change time on cyclic events with the same value and reads', async function () {
            this.timeout(15_000);
            const changed = await timestamps(state);
            for (let index = 0; index < 2; index++) {
                await nextSecond();
                const cyclic = await event(0);
                cyclic.event.should.be.above(changed.event);
                cyclic.valueChange.should.equal(changed.valueChange);
            }

            await nextSecond();
            const output = await exec(`Write(${state}.State());`);
            output.should.equal('0');
            const read = await timestamps(state);
            read.valueChange.should.equal(changed.valueChange);
        });
    });

    cleanupTest();
});
