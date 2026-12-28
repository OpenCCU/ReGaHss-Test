/* global describe, step, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Tests what a request of the web server of ReGaHss may make it execute,
// according to the user logged in with its session.
//
// The WebUI passes the parameters of its pages as a script in the POST data
// of the request. ReGaHss executed this script, and expressions in the URL
// parameters, for every logged in user: a user or a guest of the WebUI ran
// any script with it, e.g. system.Exec(), read the password hash of the
// administrator or made himself an administrator, as the script engine took
// the user from the variable sessionUserID, which a request can set.
//
// - a page requested by an administrator, and the remote script interface
//   (/rega.exe): any script, as before
// - a page requested by another user: data only (declarations of variables
//   with constant values, system.SetSessionVar() with constant arguments), a
//   script is refused with status 403
// - a page requested without a logged in user: nothing
// - URL parameters of pages are constants or text, no expressions
// - the variables identifying the session (sessionId, sessionUserID,
//   sessionUserName, httpUserAgent) are set by ReGaHss only, and the rights
//   of the script engine are the ones of the user of the session
// - system.Exec() is refused in pages not requested by an administrator
// - the access level of a page is derived from its normalized path only

const fs = require('fs');
const path = require('path');

const {
    regaLabel,
    workerDir,
    ReGaInstance,
    requireRegaVersion
} = require('../lib/helper.js');

require('should');

const fixtureDir = path.join(__dirname, 'fixtures', 'www', 'session-rights');

// text of a file outside of the document root
const outside = 'OUTSIDE-OF-THE-DOCUMENT-ROOT';

/**
 * Creates the document root of the web server of ReGaHss from the fixture
 * pages of this test, with files next to it (outside.txt, and outside.dat,
 * which is no page: such a file is served without a session).
 *
 * @param {string} dir - directory to create the document root in (dir/www)
 * @returns {string} the document root
 */
function createDocRoot(dir) {
    fs.rmSync(dir, {recursive: true, force: true});
    fs.mkdirSync(dir, {recursive: true});
    fs.cpSync(fixtureDir, path.join(dir, 'www'), {recursive: true});
    fs.writeFileSync(path.join(dir, 'outside.txt'), outside);
    fs.writeFileSync(path.join(dir, 'outside.dat'), outside);
    return path.join(dir, 'www');
}

// POST data as sent by the WebUI (ReGa.encode())
const encode = script => '<prototypejs><![CDATA[' + encodeURIComponent(script) + ']]></prototypejs>';

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;
    let dir = null;
    const users = {admin: {name: 'Admin', password: 'adminpw', id: '1004'}, user: {name: 'normalo', password: 'userpw'}, guest: {name: 'gast', password: 'guestpw'}};

    // script of the remote script interface (/rega.exe)
    const remote = async script => (await instance.exec(script)).output;

    const request = options => instance.client.request({timeout: 30_000, ...options});

    // logs a user in and returns the id of the session (@...@)
    const login = async who => {
        const response = await request({method: 'POST', path: '/login.htm', body: 'tbUsername=' + users[who].name + '&tbPassword=' + users[who].password});
        response.statusCode.should.equal(302, response.text);
        const match = /^\/pages\/index\.htm\?sid=(@\w+@)$/.exec(response.headers.location);
        (match === null).should.be.false('location of the login of ' + who + ': ' + response.headers.location);
        return match[1];
    };

    // requests a page with the session of a user (a new login, unless sid is given)
    const page = async (who, file, {body, parameters = '', sid} = {}) => {
        sid ||= await login(who);
        return request({method: body === undefined ? 'GET' : 'POST', path: file + '?sid=' + sid + parameters, body});
    };

    const marker = name => path.join(dir, name);
    const sleep = ms => new Promise(resolve => {
        setTimeout(resolve, ms);
    });

    // added in ReGaHss R1.00.0388.0292
    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0292');
    });

    describe('init', function () {
        step('should start ReGaHss [' + regaLabel + ']', async function () {
            this.timeout(60_000);
            dir = path.join(workerDir(), 'session-rights');
            instance = new ReGaInstance({
                name: 'session-rights',
                httpDocPath: createDocRoot(dir),
                config: {SessionMaxCount: '300', SessionTimeout: '600'}
            });
            await instance.start({testFile: __filename});
            await instance.ready();
            await instance.waitFor(/ReGa entering normal operation/);
        });

        step('should create a user and a guest', async function () {
            this.timeout(30_000);
            const output = await remote(`
var sessionUserID = ${users.admin.id};
object users = dom.GetObject(ID_USERS);
object u = users.UsersAdd(); u.Name("${users.user.name}"); u.UserBlankPwd("${users.user.password}"); u.UserLevel(iulUser);
object g = users.UsersAdd(); g.Name("${users.guest.name}"); g.UserBlankPwd("${users.guest.password}"); g.UserLevel(iulGuest);
dom.GetObject(${users.admin.id}).UserBlankPwd("${users.admin.password}");
Write(u.ID() # ":" # u.UserLevel() # " " # g.ID() # ":" # g.UserLevel() # " " # dom.GetObject(${users.admin.id}).UserLevel());`);
            const match = /^(\d+):2 (\d+):1 8$/.exec(output);
            (match === null).should.be.false('users: ' + output);
            users.user.id = match[1];
            users.guest.id = match[2];
        });
    });

    describe('POST data of a page', function () {
        const probe = 'Write("PROBE:" # dom.GetObject(' + users.admin.id + ').Name());';

        for (const who of ['user', 'guest']) {
            for (const file of ['/pages/tabs/control/page.htm', '/esp/exec.htm', '/esp/vars.htm']) {
                step('should refuse a script of a ' + who + ' (' + file + ')', async function () {
                    this.timeout(30_000);
                    for (const body of [probe, encode(probe)]) {
                        const logged = instance.waitFor(/WARNING: .*refuses the request of .*POST data is a script/, {buffered: false, timeout: 10_000});
                        const response = await page(who, file, {body});
                        response.statusCode.should.equal(403, response.text);
                        response.text.should.equal('Forbidden');
                        await logged;
                    }
                });
            }
        }

        step('should not execute any part of a refused script', async function () {
            this.timeout(30_000);
            const response = await page('guest', '/esp/exec.htm', {
                body: 'string a = "x"; dom.GetObject(ID_SYSTEM_VARIABLES).Add(dom.CreateObject(OT_VARDP, "RIGHTS-MARKER").ID()); string o; string e; system.Exec("touch ' + marker('post') + '", &o, &e);'
            });
            response.statusCode.should.equal(403, response.text);
            (await remote('Write(dom.GetObject("RIGHTS-MARKER"));')).should.equal('null');
            await sleep(500);
            fs.existsSync(marker('post')).should.be.false();
        });

        step('should execute a script of an administrator', async function () {
            this.timeout(30_000);
            for (const body of [probe, encode(probe)]) {
                const response = await page('admin', '/pages/tabs/control/page.htm', {body});
                response.statusCode.should.equal(200, response.text);
                response.text.should.startWith('PROBE:AdminPAGE:control');
            }
        });

        for (const who of ['user', 'guest']) {
            step('should take the data of a ' + who, async function () {
                this.timeout(30_000);
                for (const [body, result] of [
                    ['string a = "abc"; integer b = 5;', '|a=abc|type=4|b=5|type=2'],
                    ['string a = \'a"b\'; real b = -1.5;', '|a=a"b|type=4|b=-1.500000|type=3'],
                    ['boolean a = true;var b = ^raw "text"^;', '|a=true|type=1|b=raw "text"|type=4'],
                    ['integer a = "12"; string b = 34;', '|a=12|type=4|b=34|type=2'],
                    [';string a="x\\"y";;\r\n\tinteger b=-7 ;', '|a=x"y|type=4|b=-7|type=2'],
                    ['integer a = iulAdmin; string b;', '|a=8|type=2|b=|type=4'],
                    // variables named like constants, as the WebUI sends them (channels)
                    ['string channels = "1\t2"; integer iulAdmin = 1; string dom = "x"; boolean true = false; integer a = iulAdmin; boolean b = true;', '|a=8|type=2|b=true|type=1'],
                    ['string a = "dom.GetObject(1004).Name()"; string b = "system.Exec(\\"x\\");";', '|a=dom.GetObject(1004).Name()|type=4|b=system.Exec("x");|type=4']
                ]) {
                    for (const data of [body, encode(body)]) {
                        const response = await page(who, '/pages/tabs/control/page.htm', {body: data});
                        response.statusCode.should.equal(200, body + ': ' + response.text);
                        response.text.trim().should.equal('PAGE:control' + result, body);
                    }
                }
            });
        }

        step('should set session variables of a user by system.SetSessionVar() with constants', async function () {
            this.timeout(30_000);
            const sid = await login('user');
            let response = await page('user', '/esp/vars.htm', {sid, body: 'string a = "x"; system.SetSessionVar("sessionCTV", "true"); system.SetSessionVar(\'sessionLS\', 5); system.SetSessionVar("session.filter 1", "y"); system.SetSessionVar(^sessionRaw^, ^z^);'});
            response.statusCode.should.equal(200, response.text);
            response.text.should.containEql('|ctv=true|a=x|');
            // kept with the session
            response = await page('user', '/esp/vars.htm', {sid});
            response.text.should.containEql('|ctv=true');
            response.text.should.not.containEql('|a=');
        });

        step('should refuse everything else than data of a user', async function () {
            this.timeout(60_000);
            const sid = await login('user');
            for (const body of [
                'string a = "a" # "b";',
                'string a = dom.GetObject(1004).Name();',
                'string a = sessionUserID;',
                'integer a = 1 + 2;',
                'integer a = (1);',
                'string a = "x".Length();',
                'object a = dom;',
                'object a = dom.GetObject(1004);',
                'idarray a;',
                'var a = system;',
                'string a = system.Exec("id");',
                'a = "x";',
                'string a = "x"; a = "y";',
                'string a = "x"; Write(a);',
                'Write("x");',
                'WriteLine("x");',
                'Call("/esp/system.fn::x()");',
                'system.Exec("id");',
                'system.SetSessionVar("x", system.Exec("id"));',
                'system.SetSessionVar("x", dom.GetObject(1004).Name());',
                'system.SetSessionVar("x" # "y", "z");',
                'string a = "x"; system.SetSessionVar(a, "z");',
                'system.SetSessionVar("x", "y").Length();',
                'system.SetSessionVar("x", "y", "z");',
                'system.DeleteSessionVar("x");',
                'system.ClearSession("x");',
                'string sessionUserID = "1004";',
                'var sessionUserID = 1004;',
                'string sessionId = "x";',
                'string sessionUserName = "x";',
                'string httpUserAgent = "x";',
                'system.SetSessionVar("sessionUserID", "1004");',
                'system.SetSessionVar("sessionId", "x");',
                'system.SetSessionVar("", "x");',
                'system.SetSessionVar(^sessionUserID^, "1004");',
                'system.SetSessionVar(^^, "x");',
                'string if = "x";',
                'string a = "x"; if (a) { }',
                'string a = "x"; while (true) { }',
                'string a = "x"; foreach (a, "x") { }',
                'string a = "x"; quit;',
                '{ string a = "x"; }',
                '}',
                'string a = "x"; ! comment',
                'string a = "x"; dom.GetObject(1004).Name("y");'
            ]) {
                for (const data of [body, encode(body)]) {
                    const response = await page('user', '/esp/vars.htm', {sid, body: data});
                    response.statusCode.should.equal(403, body + ': ' + response.text);
                }
            }

            // the session and its user are kept
            const response = await page('user', '/esp/vars.htm', {sid});
            response.text.should.startWith('uid=' + users.user.id + '|sid=' + sid.replaceAll('@', '') + '|');
        });

        step('should ignore POST data which is no script', async function () {
            this.timeout(30_000);
            for (const body of [
                'a=1&b=2',
                'string a = "x"; string b = c;',
                'tbUsername=x&tbPassword=y',
                'string a = "x"; string b = "y',
                '"unterminated',
                'string a = "x"; "unterminated',
                'string a = "x"; string b = \'y',
                'string a = "x"; time b = @2026',
                'string a = "x" string b = "y";',
                'string a = ;',
                '<xml>string a = "x";</xml>',
                '\u0000\u0001\u0002'
            ]) {
                const response = await page('user', '/esp/vars.htm', {body});
                response.statusCode.should.equal(200, body + ': ' + response.text);
                response.text.should.not.containEql('|a=x', body);
                response.text.should.not.containEql('|b=y', body);
            }
        });
    });

    describe('URL parameters', function () {
        step('should take the URL parameters of a page as constants or text', async function () {
            this.timeout(60_000);
            for (const who of ['admin', 'user', 'guest']) {
                const sid = await login(who);
                for (const [value, result] of [
                    ['abc', '|a=abc|type=4'],
                    ['123', '|a=123|type=2'],
                    ['-3', '|a=-3|type=2'],
                    ['1.5', '|a=1.500000|type=3'],
                    ['"abc"', '|a=abc|type=4'],
                    ['\'abc\'', '|a=abc|type=4'],
                    ['"abc";', '|a=abc|type=4'],
                    ['true', '|a=true|type=1'],
                    ['iulAdmin', '|a=8|type=2'],
                    ['', '|a=|type=4'],
                    ['abc def', '|a=abc def|type=4'],
                    ['12abc', '|a=12abc|type=4'],
                    ['1+2', '|a=1+2|type=4'],
                    ['x+y%21', '|a=x y!|type=4'],
                    ['a%26b', '|a=a&b|type=4'],
                    ['dom', '|a=dom|type=4'],
                    ['system', '|a=system|type=4'],
                    ['sessionUserID', '|a=sessionUserID|type=4'],
                    ['dom.GetObject(1004).Name()', '|a=dom.GetObject(1004).Name()|type=4'],
                    ['"a"#"b"', '|a="a"#"b"|type=4'],
                    ['"a".Length()', '|a="a".Length()|type=4']
                ]) {
                    const response = await page(who, '/pages/tabs/control/page.htm', {sid, parameters: '&a=' + (value.includes('%') ? value : encodeURIComponent(value))});
                    response.statusCode.should.equal(200, value + ': ' + response.text);
                    response.text.trim().should.equal('PAGE:control' + result, who + ': a=' + value);
                }
            }
        });

        step('should not execute an expression of a URL parameter of a page', async function () {
            this.timeout(30_000);
            for (const who of ['admin', 'user', 'guest']) {
                for (const file of ['/esp/exec.htm', '/pages/tabs/control/page.htm']) {
                    const response = await page(who, file, {parameters: '&a=' + encodeURIComponent('system.Exec("touch ' + marker('url-' + who) + '")')});
                    response.statusCode.should.equal(200, response.text);
                }
            }

            await sleep(500);
            for (const who of ['admin', 'user', 'guest']) {
                fs.existsSync(marker('url-' + who)).should.be.false(who);
            }
        });

        step('should evaluate the URL parameters of the remote script interface', async function () {
            this.timeout(30_000);
            let response = await request({method: 'GET', path: '/rega.exe?a=' + encodeURIComponent('dom.GetObject(' + users.admin.id + ').Name()') + '&b=1%2B2'});
            response.statusCode.should.equal(200, response.text);
            response.text.should.containEql('<a>Admin</a><b>3</b>');
            response = await request({method: 'POST', path: '/rega.exe?a=' + encodeURIComponent('"x"#"y"'), body: 'Write(a # "z");'});
            response.text.should.startWith('xyz<xml>');
        });
    });

    describe('user of a page request', function () {
        step('should set the variables identifying the session itself', async function () {
            this.timeout(30_000);
            for (const who of ['admin', 'user', 'guest']) {
                const sid = await login(who);
                const expected = 'uid=' + users[who].id + '|sid=' + sid.replaceAll('@', '') + '|name=';
                let response = await page(who, '/esp/vars.htm', {sid});
                response.text.should.startWith(expected);

                // named by URL parameters
                const other = who === 'admin' ? users.user.id : users.admin.id;
                response = await page(who, '/esp/vars.htm', {sid, parameters: '&sessionUserID=' + other + '&sessionId=x&sessionUserName=y&SESSIONUSERID=' + other + '&sessionuserid=' + other});
                response.statusCode.should.equal(200, response.text);
                response.text.should.startWith(expected);
                response.text.should.not.containEql('|name=y');

                // ... and not kept with the session
                response = await page(who, '/esp/vars.htm', {sid});
                response.text.should.startWith(expected);
            }
        });

        step('should not let the script of an administrator name another user', async function () {
            this.timeout(30_000);
            const sid = await login('admin');
            let response = await page('admin', '/esp/vars.htm', {sid, body: 'string sessionUserID = "' + users.guest.id + '"; system.SetSessionVar("sessionId", "x");'});
            response.statusCode.should.equal(200, response.text);
            response.text.should.startWith('uid=' + users.admin.id + '|sid=' + sid.replaceAll('@', '') + '|');
            response = await page('admin', '/esp/vars.htm', {sid});
            response.text.should.startWith('uid=' + users.admin.id + '|sid=' + sid.replaceAll('@', '') + '|');
        });

        step('should not let a page set the variables identifying the session', async function () {
            this.timeout(30_000);
            for (const who of ['admin', 'user', 'guest']) {
                const response = await page(who, '/esp/setuser.htm');
                response.statusCode.should.equal(200, response.text);
                response.text.trim().should.equal('set=false|uid=' + users[who].id);
            }
        });

        step('should apply the rights of the user of the session to the objects', async function () {
            this.timeout(30_000);
            const level = async id => remote('Write(dom.GetObject(' + id + ').UserLevel());');

            // a user who names the administrator does not become one ...
            for (const [parameters, body] of [
                ['&sessionUserID=' + users.admin.id + '&target=' + users.user.id + '&level=8', undefined],
                ['&sessionUserID=' + users.admin.id, 'integer target = ' + users.user.id + '; integer level = 8;']
            ]) {
                const response = await page('user', '/esp/level.htm', {parameters, body});
                response.statusCode.should.equal(200, response.text);
                response.text.trim().should.equal('set=false|level=2');
                (await level(users.user.id)).should.equal('2');
            }

            // ... and does not change the administrator
            let response = await page('user', '/esp/level.htm', {parameters: '&sessionUserID=' + users.admin.id + '&target=' + users.admin.id + '&level=1'});
            response.statusCode.should.equal(200, response.text);
            response.text.should.not.containEql('set=true');
            (await level(users.admin.id)).should.equal('8');

            // the administrator changes the level of a user, whoever he names
            response = await page('admin', '/esp/level.htm', {parameters: '&sessionUserID=' + users.guest.id + '&target=' + users.guest.id + '&level=2'});
            response.text.trim().should.equal('set=true|level=2');
            (await level(users.guest.id)).should.equal('2');
            response = await page('admin', '/esp/level.htm', {body: 'integer target = ' + users.guest.id + '; integer level = 1;'});
            response.text.trim().should.equal('set=true|level=1');
            (await level(users.guest.id)).should.equal('1');
        });

        step('should start a process only in a page requested by an administrator', async function () {
            this.timeout(30_000);
            for (const who of ['user', 'guest']) {
                const logged = instance.waitFor(/WARNING: system\.Exec\(\) refused/, {buffered: false, timeout: 10_000});
                const response = await page(who, '/esp/command.htm');
                response.statusCode.should.equal(200, response.text);
                response.text.trim().should.equal('exec=-1|');
                await logged;
            }

            const response = await page('admin', '/esp/command.htm');
            response.text.trim().should.equal('exec=0|executed');
        });
    });

    describe('access level of a page', function () {
        const refused = response => {
            response.text.should.not.containEql('PAGE:');
            response.text.should.not.containEql('PROBE');
            response.statusCode.should.be.oneOf(302, 404);
            if (response.statusCode === 302) {
                response.headers.location.should.equal('/login.htm');
            }
        };

        step('should serve the pages of the level of the user', async function () {
            this.timeout(30_000);
            for (const [who, file, allowed] of [
                ['admin', '/pages/tabs/admin/page.htm', true],
                ['admin', '/pages/tabs/user/page.htm', true],
                ['admin', '/pages/tabs/control/page.htm', true],
                ['user', '/pages/tabs/admin/page.htm', false],
                ['user', '/pages/tabs/user/page.htm', true],
                ['user', '/pages/tabs/control/page.htm', true],
                ['guest', '/pages/tabs/admin/page.htm', false],
                ['guest', '/pages/tabs/user/page.htm', false],
                ['guest', '/pages/tabs/control/page.htm', true]
            ]) {
                const response = await page(who, file);
                if (allowed) {
                    response.statusCode.should.equal(200, who + ' ' + file + ': ' + response.text);
                    response.text.trim().should.equal('PAGE:' + file.split('/')[3]);
                } else {
                    refused(response);
                }
            }
        });

        step('should derive the level from the path of the page only', async function () {
            this.timeout(60_000);
            for (const who of ['user', 'guest']) {
                for (const [file, parameters] of [
                    ['/pages/tabs/admin/page.htm', '&x=/pages/tabs/user'],
                    ['/pages/tabs/admin/page.htm', '&x=/pages/tabs/user/page.htm&y=/pages/tabs/control'],
                    ['pages/tabs/admin/page.htm', ''],
                    ['./pages/tabs/admin/page.htm', ''],
                    ['.//pages/tabs/admin/page.htm', ''],
                    ['pages/tabs/./admin/page.htm', '&x=/pages/tabs/user'],
                    ['/pages/tabs/./admin/page.htm', ''],
                    ['/pages/./tabs/admin/page.htm', ''],
                    ['/pages//tabs/admin/page.htm', ''],
                    ['/pages/tabs//admin/page.htm', ''],
                    ['//pages/tabs/admin//page.htm', ''],
                    ['/pages/tabs/%2e/admin/page.htm', ''],
                    ['/pages/tabs%2f/admin/page.htm', ''],
                    ['/pages/tabs/user/../admin/page.htm', ''],
                    ['/pages/tabs/user/%2e%2e/admin/page.htm', ''],
                    ['/pages/tabs/control/../admin/page.htm', ''],
                    ['/esp/../pages/tabs/admin/page.htm', ''],
                    ['/xml-api/../pages/tabs/admin/page.htm', '']
                ]) {
                    for (const body of [undefined, 'Write("PROBE");', 'string a = "x";']) {
                        refused(await page(who, file, {parameters, body}));
                    }
                }
            }
        });

        step('should normalize the path of the pages of an administrator', async function () {
            this.timeout(30_000);
            for (const file of ['/pages/tabs/./admin/page.htm', '/pages//tabs/admin/page.htm', '//pages/tabs/admin//page.htm', 'pages/tabs/admin/page.htm', './pages/tabs/admin/page.htm']) {
                const response = await page('admin', file);
                response.statusCode.should.equal(200, file + ': ' + response.text);
                response.text.trim().should.equal('PAGE:admin');
            }
        });

        step('should not serve a path leaving a directory', async function () {
            this.timeout(30_000);
            const sid = await login('admin');
            for (const file of [
                '/../outside.txt',
                '/../outside.dat',
                '/esp/../../outside.dat',
                '/pages/tabs/admin/../../../../outside.dat',
                '/%2e%2e/outside.txt',
                '/esp/../../outside.txt',
                '/pages/tabs/admin/../../../../outside.txt',
                '/..\\outside.txt',
                '/pages/tabs/user/../admin/page.htm'
            ]) {
                for (const query of ['', '?sid=' + sid]) {
                    const response = await request({method: 'GET', path: file + query});
                    response.statusCode.should.equal(404, file + query + ': ' + response.text);
                    response.text.should.not.containEql(outside);
                    response.text.should.not.containEql('PAGE:');
                }
            }
        });

        step('should leave a session without rights for a page without its user', async function () {
            this.timeout(30_000);
            const sid = await login('user');
            refused(await page('user', '/pages/tabs/admin/page.htm', {sid}));

            // the session is kept for the login, but gets no other page any more
            for (const [file, body] of [
                ['/esp/vars.htm', undefined],
                ['/esp/exec.htm', 'Write("PROBE");'],
                ['/esp/vars.htm', 'string a = "x";'],
                ['/pages/tabs/control/page.htm', undefined],
                ['/pages/tabs/user/page.htm', undefined]
            ]) {
                refused(await page('user', file, {sid, body}));
            }

            let response = await page('user', '/login.htm', {sid, parameters: '&error=1'});
            response.statusCode.should.equal(200, response.text);
            response.text.trim().should.equal('PAGE:login|error=1');

            // login with this session
            response = await request({method: 'POST', path: '/login.htm?sid=' + sid, body: 'tbUsername=' + users.user.name + '&tbPassword=' + users.user.password});
            response.statusCode.should.equal(302, response.text);
            response = await page('user', '/esp/vars.htm', {sid});
            response.statusCode.should.equal(200, response.text);
            response.text.should.startWith('uid=' + users.user.id + '|');
        });
    });

    describe('requests without a user', function () {
        step('should not execute the POST data of a page checking the session itself (/xml-api)', async function () {
            this.timeout(30_000);
            for (const body of [
                'Write("PROBE");',
                encode('Write("PROBE");'),
                'string a = "x";',
                'string o; string e; system.Exec("touch ' + marker('xml-api') + '", &o, &e);'
            ]) {
                for (const query of ['', '?sid=@0123456789@', '?sid=' + await login('admin')]) {
                    const response = await request({method: 'POST', path: '/xml-api/page.txt' + query, body});
                    response.statusCode.should.equal(200, response.text);
                    response.text.should.startWith('PAGE:xml-api|sid=');
                    response.text.should.not.containEql('|a=');
                }
            }

            await sleep(500);
            fs.existsSync(marker('xml-api')).should.be.false();
        });

        step('should pass the session id and the URL parameters to such a page', async function () {
            this.timeout(30_000);
            const response = await request({method: 'GET', path: '/xml-api/page.txt?sid=@0123456789@&a=5&b=' + encodeURIComponent('dom.GetObject(1004).Name()') + '&sessionUserID=' + users.admin.id});
            response.statusCode.should.equal(200, response.text);
            response.text.trim().should.equal('PAGE:xml-api|sid=0123456789|uid=|a=5|type=2|b=dom.GetObject(1004).Name()|type=4');
        });

        step('should not execute the POST data of a request without a session', async function () {
            this.timeout(30_000);
            for (const file of ['/esp/exec.htm', '/esp/vars.htm', '/pages/tabs/control/page.htm', '/pages/index.htm', '/login.htm', '/']) {
                for (const query of ['', '?a=1', '?sid=@0123456789@']) {
                    const response = await request({method: 'POST', path: file + query, body: 'Write("PROBE");'});
                    response.text.should.not.containEql('PROBE', file + query);
                    response.statusCode.should.not.equal(200, file + query);
                }
            }
        });

        step('should give the session of an automatic login the rights of its user', async function () {
            this.timeout(30_000);
            await remote('var sessionUserID = ' + users.admin.id + '; Write(dom.GetObject(ID_USERS).UsersDefaultLogin(dwcPC, ' + users.guest.id + '));');
            let response = await request({method: 'GET', path: '/pages/index.htm?client=3'});
            response.statusCode.should.equal(302, response.text);
            const match = /^\/pages\/index\.htm\?sid=(@\w+@)$/.exec(response.headers.location);
            (match === null).should.be.false('location: ' + response.headers.location);
            const sid = match[1];

            response = await page('guest', '/esp/vars.htm', {sid, body: 'string a = "x";'});
            response.statusCode.should.equal(200, response.text);
            response.text.should.startWith('uid=' + users.guest.id + '|');
            response.text.should.containEql('|a=x|');
            response = await page('guest', '/esp/exec.htm', {sid, body: 'Write("PROBE");'});
            response.statusCode.should.equal(403, response.text);
            (await page('guest', '/esp/command.htm', {sid})).text.trim().should.equal('exec=-1|');
            await remote('var sessionUserID = ' + users.admin.id + '; dom.GetObject(ID_USERS).UsersDefaultLogin(dwcPC, 0);');
        });
    });

    describe('remote script interface', function () {
        step('should execute any script', async function () {
            this.timeout(30_000);
            (await remote('string o; string e; system.Exec("echo executed", &o, &e); Write(o);')).should.equal('executed\n');
            (await remote('Write(dom.GetObject(' + users.admin.id + ').Name());')).should.equal('Admin');
        });

        step('should take the user named by the script', async function () {
            this.timeout(30_000);
            // (as used by this test to create its users)
            (await remote('Write(dom.GetObject(' + users.guest.id + ').UserLevel(iulUser));')).should.equal('false');
            (await remote('var sessionUserID = ' + users.admin.id + '; Write(dom.GetObject(' + users.guest.id + ').UserLevel(iulGuest));')).should.equal('true');
        });
    });

    describe('cleanup', function () {
        step('should still run', async function () {
            this.timeout(30_000);
            (await remote('Write("alive");')).should.equal('alive');
        });

        step('should stop ReGaHss', async function () {
            this.timeout(60_000);
            await instance.stop();
            instance = null;
        });
    });

    after(async function () {
        if (instance) {
            await instance.stop();
        }
    });
});
