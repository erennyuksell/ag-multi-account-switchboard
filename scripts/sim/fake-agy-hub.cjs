#!/usr/bin/env node
// A stand-in for an agy hub, for scripts/test-agy-switch.cjs. Started under
// the name "agy --hub --hub-port=N --csrf_token=T" so the extension's own
// process lookup finds it, and answers the three RPCs the switch uses.
//
//   node fake-agy-hub.cjs <port> <csrf> <storeFile> <eventsFile> <mode> <fixedEmail>
//
// mode
//   reload       GetAuthStatus re-reads the store after 2 s, like agy on macOS
//   reload7      the same after 7 s
//   restartOnly  GetAuthStatus changes nothing; a new hub reads the store on start
//   never        the hub keeps fixedEmail whatever the store says

const http = require('http');
const fs = require('fs');

const [port, csrf, storeFile, eventsFile, mode, fixedEmail] = process.argv.slice(2);
const readStore = () => { try { return JSON.parse(fs.readFileSync(storeFile, 'utf8')).email || ''; } catch { return ''; } };
const event = (name) => fs.appendFileSync(eventsFile, JSON.stringify({ at: Date.now(), pid: process.pid, name }) + '\n');

let email = mode === 'never' ? fixedEmail : readStore();
event('start');

http.createServer((req, res) => {
    if (req.headers['x-codeium-csrf-token'] !== csrf) { res.writeHead(401); return res.end(); }
    const method = req.url.split('/').pop();
    req.resume();
    req.on('end', () => {
        const ok = (body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (method === 'GetUserStatus') return ok({ userStatus: { email } });
        if (method === 'GetAuthStatus') {
            event('GetAuthStatus');
            const delay = mode === 'reload' ? 2_000 : mode === 'reload7' ? 7_000 : 0;
            return setTimeout(() => {
                if (mode === 'reload' || mode === 'reload7') email = readStore();
                ok({});
            }, delay);
        }
        if (method === 'Restart') {
            event('Restart');
            ok({});
            return setTimeout(() => process.exit(42), 50);
        }
        res.writeHead(404); res.end();
    });
}).listen(Number(port), '127.0.0.1');
