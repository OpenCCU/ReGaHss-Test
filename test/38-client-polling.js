/* global describe, it, before, afterEach */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Long polling of value changes by clients of ReGaHss (e.g. integrations of
// other systems getting the changes of system variables without polling all
// of them): a client registers (dom.ClientRegisterPolling()), subscribes
// objects (dom.ClientAddObjectIDs()) and waits for their changes
// (dom.ClientPollData()), which ReGaHss buffers between two polls.
// see https://github.com/OpenCCU/OpenCCU/issues/258

const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    requireRegaVersion,
    regaInstance
} = require('../lib/helper.js');
const {
    sleep, exec, createSysvars, createProgram, set, value, until
} = require('../lib/script-helpers.js');

require('should');

const id = name => `dom.GetObject(${JSON.stringify(name)}).ID()`;

// registers a client, subscribes the given IDs (a script expression) and
// sets the maximum and minimum response time of its polls
async function register(ids, maxResponseTime = 10_000, minResponseTime = 0) {
    const client = Number(await exec(`
integer c = dom.ClientRegisterPolling();
if (c > 0) {
  dom.ClientAddObjectIDs(c, ${ids});
  dom.ClientMaxResponseTime(c, ${maxResponseTime});
  dom.ClientMinResponseTime(c, ${minResponseTime});
}
Write(c);`));
    client.should.be.above(0, 'client not registered');
    registered.add(client);
    return client;
}

const unregister = client => exec(`Write(dom.ClientUnregisterPolling(${client}));`);
const poll = client => exec(`Write(dom.ClientPollData(${client}));`);
// waits until the poll of the client waits for changes in ReGaHss (logged
// when it starts waiting), instead of a fixed delay
const waiting = client => regaInstance().waitFor(new RegExp(`client register ID = ${client}; wait for event max ms`), {timeout: 10_000});

// the clients registered by the tests, unregistered after each test (also
// after a failed one, so that the next tests find a free client)
const registered = new Set();

// the entries of a poll: [{dpid, valtype, ts, value}]
function entries(data) {
    return [...data.matchAll(/<obj>(.*?)<\/obj>/g)].map(([, object]) => Object.fromEntries([...object.matchAll(/<(\w+)>(.*?)<\/\1>/g)].map(([, key, value]) => [key, value])));
}

function count(data) {
    const match = /<count>(\d+)<\/count>/.exec(data);
    return match ? Number(match[1]) : null;
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: true});

    describe('long polling of value changes', function () {
        // added in ReGaHss R1.00.0388.0278
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0278');
        });

        afterEach(async function () {
            for (const client of registered) {
                await unregister(client);
            }

            registered.clear();
        });

        it('should create the system variables', async function () {
            this.timeout(30_000);
            await createSysvars({
                'CP Num': 'number', 'CP Bool': 'bool', 'CP Str': 'string', 'CP Other': 'number'
            });
        });

        it('should register a client with an ID which cannot be guessed', async function () {
            this.timeout(30_000);
            const first = await register(id('CP Num'));
            const second = await register(id('CP Num'));
            // (the low 5 bits are the slot 1..16 of the client, the other ones random)
            for (const client of [first, second]) {
                client.should.be.above(31);
                (client % 32).should.be.within(1, 16);
            }

            first.should.not.equal(second);
            // (the ID of the slot alone, as before, is no client)
            (await exec(`Write(dom.ClientUnregisterPolling(${first % 32}));`)).should.equal('false');
            (await unregister(first)).should.equal('true');
            (await unregister(second)).should.equal('true');
            // (registered again in the same slot, a client gets another ID)
            const third = await register(id('CP Num'));
            third.should.not.equal(first);
            (await unregister(third)).should.equal('true');
        });

        it('should return the changes of subscribed system variables as soon as they happen', async function () {
            this.timeout(30_000);
            const client = await register(`${id('CP Num')} # "," # ${id('CP Bool')}`);
            const start = Date.now();
            const pending = poll(client);
            await waiting(client);
            await exec('dom.GetObject("CP Num").State(21.5); dom.GetObject("CP Bool").State(true); dom.GetObject("CP Other").State(7);');
            let data = await pending;
            (Date.now() - start).should.be.below(5000, data);
            // (the poll answers with the first change, the second one may come with the next poll)
            if (count(data) < 2) {
                data += await poll(client);
            }

            const objects = entries(data);
            objects.map(object => Number(object.value)).should.eql([21.5, 1], data);
            // (with the local time of the change)
            for (const object of objects) {
                object.ts.should.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
            }

            (await unregister(client)).should.equal('true');
        });

        it('should buffer the changes between two polls and answer after the maximum response time without changes', async function () {
            this.timeout(30_000);
            const client = await register(id('CP Num'), 1500);
            await exec('object sv = dom.GetObject("CP Num"); sv.State(1); sv.State(2); sv.State(2);');
            await sleep(300);
            let data = await poll(client);
            entries(data).map(object => Number(object.value)).should.eql([1, 2, 2], data);
            const start = Date.now();
            data = await poll(client);
            count(data).should.equal(0, data);
            (Date.now() - start).should.be.within(1000, 5000);
            (await unregister(client)).should.equal('true');
        });

        it('should escape the values for XML', async function () {
            this.timeout(30_000);
            const client = await register(id('CP Str'));
            await set('CP Str', 'a<b&"c\'d>');
            await sleep(300);
            const data = await poll(client);
            data.should.containEql('<value>a&lt;b&amp;&quot;c&apos;d&gt;</value>');
            (await unregister(client)).should.equal('true');
        });

        it('should subscribe all system variables, also the ones created later, and lists of IDs separated by tabs', async function () {
            this.timeout(30_000);
            const all = await register('"sysvars"');
            // (the IDs as returned by EnumIDs(), separated by tabs)
            const listed = await register('dom.GetObject(ID_SYSTEM_VARIABLES).EnumIDs()');
            const subscribed = Number(await exec(`Write(dom.ClientRegisteredIDArray(${listed}).Count());`));
            const sysvars = Number(await exec('Write(dom.GetObject(ID_SYSTEM_VARIABLES).Count());'));
            subscribed.should.equal(sysvars);
            await createSysvars({'CP New': 'number'});
            await set('CP New', 42);
            await sleep(300);
            const data = await poll(all);
            const newId = await exec(`Write(${id('CP New')});`);
            entries(data).filter(object => object.dpid === newId).map(object => Number(object.value)).should.containEql(42, data);
            // (the current values of all system variables)
            const values = await exec(`Write(dom.ClientGetSubscribedValues(${all}, "sysvars"));`);
            count(values).should.equal(sysvars + 1, values);
            (await unregister(all)).should.equal('true');
            (await unregister(listed)).should.equal('true');
        });

        it('should support 16 clients', async function () {
            this.timeout(60_000);
            const clients = [];
            for (let index = 0; index < 16; index++) {
                clients.push(await register(id('CP Num')));
            }

            new Set(clients).size.should.equal(16);
            (await exec('Write(dom.ClientRegisterPolling());')).should.equal('0');
            await set('CP Num', 99);
            await sleep(300);
            for (const client of clients) {
                entries(await poll(client)).map(object => Number(object.value)).should.containEql(99);
                (await unregister(client)).should.equal('true');
            }
        });

        it('should serve other requests while 16 clients are waiting for changes', async function () {
            this.timeout(60_000);
            const clients = [];
            for (let index = 0; index < 16; index++) {
                clients.push(await register(id('CP Num'), 20_000));
            }

            const polls = clients.map(client => poll(client));
            await Promise.all(clients.map(client => waiting(client)));
            // (a script and a page of the web server)
            let start = Date.now();
            (await exec('Write("ok");')).should.equal('ok');
            (Date.now() - start).should.be.below(2000);
            start = Date.now();
            const response = await fetch(`http://127.0.0.1:${regaInstance().ports.http}/cache-test/`);
            (response.status).should.be.below(500);
            (Date.now() - start).should.be.below(2000);
            // (all waiting polls get the change)
            start = Date.now();
            await set('CP Num', 77);
            const results = await Promise.all(polls);
            (Date.now() - start).should.be.below(5000);
            for (const data of results) {
                entries(data).map(object => Number(object.value)).should.containEql(77, data);
            }
        });

        it('should not wait for changes in the script of a program', async function () {
            this.timeout(60_000);
            const client = await register(id('CP Num'), 20_000);
            await createSysvars({'CP Prog Trigger': 'bool', 'CP Prog Result': 'string'});
            await createProgram({
                name: 'CP Prog',
                rules: [{
                    conditions: [[{sysvar: 'CP Prog Trigger', value: true, trigger: 'update'}]],
                    destinations: [{script: `dom.GetObject("CP Prog Result").State(dom.ClientPollData(${client}));`}]
                }]
            });
            const start = Date.now();
            await set('CP Prog Trigger', true);
            // (at once instead of after the maximum response time of 20 s)
            await until(async () => (await value('CP Prog Result')).includes('<error>not allowed in programs</error>'), true, 10_000);
            (Date.now() - start).should.be.below(5000);
            // (the client itself is not affected)
            await set('CP Num', 3);
            await sleep(300);
            entries(await poll(client)).map(object => Number(object.value)).should.containEql(3);
        });

        it('should answer an unknown client with an error', async function () {
            this.timeout(30_000);
            const client = await register(id('CP Num'));
            (await unregister(client)).should.equal('true');
            const data = await poll(client);
            data.should.containEql('<error>unknown client</error>');
            count(data).should.equal(0);
            (await exec(`Write(dom.ClientGetSubscribedValues(${client}, ${id('CP Num')}));`)).should.containEql('<error>unknown client</error>');
        });

        it('should answer a poll of a client unregistered while polling with an error', async function () {
            this.timeout(30_000);
            const client = await register(id('CP Num'), 20_000);
            const start = Date.now();
            const pending = poll(client);
            await waiting(client);
            (await unregister(client)).should.equal('true');
            (await pending).should.containEql('<error>unknown client</error>');
            (Date.now() - start).should.be.below(5000);
        });

        it('should unregister a client which does not poll any more', async function () {
            this.timeout(30_000);
            const client = await register(id('CP Num'), 500);
            // (after twice the maximum response time)
            await sleep(3500);
            await set('CP Num', 5);
            await sleep(500);
            (await poll(client)).should.containEql('<error>unknown client</error>');
        });

        it('should report the changes lost when the buffer of a client is full', async function () {
            this.timeout(60_000);
            const client = await register(id('CP Num'));
            await exec('integer i = 0; object sv = dom.GetObject("CP Num"); while (i < 1500) { sv.State(i); i = i + 1; }');
            await sleep(1000);
            const data = await poll(client);
            const lost = /<lost>(\d+)<\/lost>/.exec(data);
            (lost !== null).should.be.true(data.slice(0, 200));
            Number(lost[1]).should.be.above(0);
            // (no more lost changes reported by the next poll)
            await set('CP Num', 1);
            await sleep(300);
            (await poll(client)).should.not.containEql('<lost>');
            (await unregister(client)).should.equal('true');
        });

        it('should return the changes of a data point of a device', async function () {
            this.timeout(30_000);
            const client = await register(id('BidCos-RF.BidCoS-RF:3.PRESS_SHORT'));
            await simulator().interface('BidCos-RF').event('BidCoS-RF:3', 'PRESS_SHORT', true);
            await sleep(500);
            const data = await poll(client);
            entries(data).map(object => object.value).should.containEql('1', data);
            (await unregister(client)).should.equal('true');
        });
    });

    describe('adding and removing the object IDs of a client', function () {
        // fixed in ReGaHss R1.00.0388.0281
        // see https://github.com/OpenCCU/OpenCCU/issues/4856
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0281');
        });

        afterEach(async function () {
            for (const client of registered) {
                await unregister(client);
            }

            registered.clear();
        });

        it('should count only the object IDs not added already', async function () {
            this.timeout(30_000);
            const client = await register('""');
            (await exec(`
string num = ${id('CP Num')};
string bool = ${id('CP Bool')};
WriteLine(dom.ClientAddObjectIDs(${client}, num));
WriteLine(dom.ClientAddObjectIDs(${client}, num));
WriteLine(dom.ClientAddObjectIDs(${client}, num # "," # bool # "," # bool));
WriteLine(dom.ClientAddObjectIDs(${client}, "sysvars"));
WriteLine(dom.ClientAddObjectIDs(${client}, "sysvars"));
Write(dom.ClientRegisteredIDArray(${client}).Count());`)).split('\r\n').should.eql(['1', '0', '1', '1', '0', '2']);
        });

        it('should remove object IDs, so that their changes are not returned any more', async function () {
            this.timeout(30_000);
            const client = await register(`${id('CP Num')} # "," # ${id('CP Bool')}`, 1000);
            // (the script is continued after the method, which ended it with an error)
            (await exec(`
string num = ${id('CP Num')};
WriteLine(dom.ClientAddObjectIDs(${client}, "sysvars"));
WriteLine(dom.ClientRemoveObjectIDs(${client}, num));
WriteLine(dom.ClientRemoveObjectIDs(${client}, num));
WriteLine(dom.ClientRemoveObjectIDs(${client}, "sysvars"));
WriteLine(dom.ClientRemoveObjectIDs(${client}, "sysvars"));
WriteLine(dom.ClientRegisteredIDArray(${client}));
Write("done");`)).split('\r\n').should.eql(['1', '1', '0', '1', '0', await exec(`Write(${id('CP Bool')});`), 'done']);
            await exec('dom.GetObject("CP Num").State(11); dom.GetObject("CP Bool").State(false);');
            await sleep(300);
            const data = await poll(client);
            entries(data).map(object => object.dpid).should.eql([await exec(`Write(${id('CP Bool')});`)], data);
            // (also a list of IDs)
            (await exec(`Write(dom.ClientRemoveObjectIDs(${client}, ${id('CP Num')} # "," # ${id('CP Bool')}));`)).should.equal('1');
            (await exec(`Write(dom.ClientRegisteredIDArray(${client}).Count());`)).should.equal('0');
        });

        it('should return an empty ID array, 0 or false for an invalid client', async function () {
            this.timeout(30_000);
            const client = await register(id('CP Num'));
            (await unregister(client)).should.equal('true');
            registered.delete(client);
            for (const invalid of [client, 0]) {
                // (the ID array of a client returned the object dom, the other methods
                // returned it as well)
                (await exec(`
var a = dom.ClientRegisteredIDArray(${invalid});
WriteLine(a.VarType() # " " # a.Count());
WriteLine(dom.ClientAddObjectIDs(${invalid}, ${id('CP Num')}));
WriteLine(dom.ClientRemoveObjectIDs(${invalid}, ${id('CP Num')}));
WriteLine(dom.ClientMaxResponseTime(${invalid}) # " " # dom.ClientMinResponseTime(${invalid}) # " " # dom.ClientResponseDelayTime(${invalid}));
Write(dom.ClientMaxResponseTime(${invalid}, 1000) # " " # dom.ClientMinResponseTime(${invalid}, 0) # " " # dom.ClientResponseDelayTime(${invalid}, 0));`)).split('\r\n').should.eql(['10 0', '0', '0', '0 0 0', 'false false false'], `client ${invalid}`);
            }
        });
    });

    cleanupTest();
});
