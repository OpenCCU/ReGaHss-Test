/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments */

// The option "logged" (DPArchive()) of internal system variables: ReGaHss
// silently ignored DPArchive(true) for a data point marked as internal, so
// the logging of an internal system variable could not be switched on in the
// WebUI. Switching on the logging of a channel (ChnArchive()) still leaves
// out the internal data points of the channel, e.g. the helper system
// variables the WebUI creates for a device.
// see https://github.com/OpenCCU/OpenCCU-Base/issues/410

const {
    rega,
    regaLabel,
    initTest,
    cleanupTest,
    requireRegaVersion
} = require('../lib/helper.js');
const {until} = require('../lib/script-helpers.js');

require('should');

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest(false);

    describe('DPArchive() of internal system variables', function () {
        // fixed in ReGaHss R1.00.0388.0277
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0277');
        });

        // (DPArchive(true) was silently ignored for a data point marked as
        // internal, so the option "logged" of an internal system variable
        // could not be switched on in the WebUI; DPArchive(false) worked)
        it('should switch the logging of an internal system variable on and off', async function () {
            this.timeout(30_000);
            const {output} = await rega.exec(`
object sv = dom.CreateObject(OT_VARDP, "DPA 410 Internal");
dom.GetObject(ID_SYSTEM_VARIABLES).Add(sv.ID());
sv.ValueType(ivtFloat); sv.ValueSubType(istGeneric); sv.ValueMin(0); sv.ValueMax(1000); sv.State(0);
sv.Internal(true);
WriteLine("internal: " # sv.Internal() # " " # sv.DPArchive());
sv.DPArchive(true);
WriteLine("on: " # sv.DPArchive());
sv.DPArchive(false);
WriteLine("off: " # sv.DPArchive());
sv.DPArchive(true);
WriteLine("on again: " # sv.DPArchive());
WriteLine("still internal: " # sv.Internal());
            `);
            output.should.equal('internal: true false\r\non: true\r\noff: false\r\non again: true\r\nstill internal: true\r\n');
        });

        it('should log the values of an internal system variable in the history', async function () {
            this.timeout(30_000);
            // (the internal system variable of the test before, logged; the
            // history thread of ReGaHss starts shortly after the first data
            // point is logged, so each check sets a new value until the
            // history contains values of the system variable)
            const check = `
object sv = dom.GetObject("DPA 410 Internal");
sv.State(sv.Value() + 1);
integer n = 0;
integer rCount;
string s;
foreach (s, dom.GetHistoryData(0, 10000, &rCount)) {
  object h = dom.GetObject(s.StrValueByIndex(";", 1));
  if (h) { if (h.ArchiveDP() == sv.ID()) { n = n + 1; } }
}
Write(n);
            `;
            await until(async () => {
                const {output} = await rega.exec(check);
                return Number(output) >= 2;
            }, true);
        });

        // (SetChannelArchive() still leaves out the internal data points of a
        // channel, e.g. the helper system variables of a device)
        it('should still leave out the internal data points when logging a channel', async function () {
            this.timeout(30_000);
            const {output} = await rega.exec(`
object chn = dom.CreateObject(OT_CHANNEL, "DPA 410 Channel");
dom.GetObject(ID_CHANNELS).Add(chn.ID());
object a = dom.CreateObject(OT_VARDP, "DPA 410 Channel Normal");
dom.GetObject(ID_SYSTEM_VARIABLES).Add(a.ID());
a.ValueType(ivtFloat); a.State(0); a.Channel(chn.ID()); chn.DPs().Add(a.ID());
object b = dom.CreateObject(OT_VARDP, "DPA 410 Channel Internal");
dom.GetObject(ID_SYSTEM_VARIABLES).Add(b.ID());
b.ValueType(ivtFloat); b.State(0); b.Internal(true); b.Channel(chn.ID()); chn.DPs().Add(b.ID());
chn.ChnArchive(true);
WriteLine("channel on: " # chn.ChnArchive() # " " # a.DPArchive() # " " # b.DPArchive());
chn.ChnArchive(false);
WriteLine("channel off: " # chn.ChnArchive() # " " # a.DPArchive() # " " # b.DPArchive());
b.DPArchive(true);
WriteLine("internal on: " # chn.ChnArchive() # " " # a.DPArchive() # " " # b.DPArchive());
chn.ChnArchive(false);
WriteLine("channel off: " # chn.ChnArchive() # " " # a.DPArchive() # " " # b.DPArchive());
            `);
            output.should.equal('channel on: true true false\r\nchannel off: false false false\r\ninternal on: true false true\r\nchannel off: false false false\r\n');
        });
    });

    cleanupTest();
});
