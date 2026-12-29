'use strict';

import 'chai/register-should';
import * as chai from 'chai';
import http from 'http';
import net from 'net';
import util from 'util';
import sgMail from '@sendgrid/mail';
import { EmailService } from '../src/lib/emailservice';
import { transports } from '../src/lib/logger';
import { MessageBroker } from '../src/lib/messagebroker';

const should = chai.should();

const SENDGRID_BASE_URL = 'https://api.sendgrid.com/';

const email = {
  from: 'bws@dummy.net',
  to: 'copayer1@domain.com',
  subject: '[test wallet] New payment received',
  bodyPlain: 'A payment of 123,000 bits has been received.',
  bodyHtml: '<html><head><style>p { color: red; }</style></head><body><p>A payment of 123,000 bits has been received.</p></body></html>'
};

interface SmtpMessage {
  from: string | null;
  to: string[];
  data: string;
}

// A minimal SMTP server, enough for one message per connection.
// It refuses every recipient at refused.example with a 550.
function startSmtpServer(): Promise<{ server: net.Server; port: number; messages: SmtpMessage[] }> {
  const messages: SmtpMessage[] = [];
  const server = net.createServer(socket => {
    let buffer = '';
    let inData = false;
    let current: SmtpMessage = { from: null, to: [], data: '' };
    socket.on('error', () => { /* client went away */ });
    socket.write('220 localhost ESMTP test\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            messages.push(current);
            current = { from: null, to: [], data: '' };
            socket.write('250 2.0.0 Ok: queued as TEST\r\n');
          } else {
            current.data += (line.startsWith('.') ? line.slice(1) : line) + '\r\n';
          }
          continue;
        }
        const addr = (line.match(/<([^>]*)>/) || [])[1];
        switch (line.slice(0, 4).toUpperCase()) {
          case 'EHLO':
          case 'HELO':
            socket.write('250-localhost\r\n250 8BITMIME\r\n');
            break;
          case 'MAIL':
            current.from = addr;
            socket.write('250 2.1.0 Ok\r\n');
            break;
          case 'RCPT':
            if (addr.endsWith('@refused.example')) {
              socket.write('550 5.1.1 Recipient address rejected\r\n');
            } else {
              current.to.push(addr);
              socket.write('250 2.1.5 Ok\r\n');
            }
            break;
          case 'DATA':
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
            break;
          case 'RSET':
            current = { from: null, to: [], data: '' };
            socket.write('250 2.0.0 Ok\r\n');
            break;
          case 'QUIT':
            socket.end('221 2.0.0 Bye\r\n');
            break;
          default:
            socket.write('502 5.5.2 Command not recognized\r\n');
        }
      }
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as net.AddressInfo).port, messages });
    });
  });
}

// A local stand-in for the SendGrid v3 API. It records every request and answers with `reply`.
function startHttpServer(reply: { status: number; body: any }): Promise<{ server: http.Server; port: number; requests: any[] }> {
  const requests: any[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(reply.body ? JSON.stringify(reply.body) : '');
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as net.AddressInfo).port, requests });
    });
  });
}

function decodeQuotedPrintable(str: string): string {
  return str
    .replace(/=\r\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

async function startEmailService(emailOpts): Promise<EmailService> {
  const emailService = new EmailService();
  await util.promisify(emailService.start).call(emailService, {
    storage: {},
    lock: {},
    messageBroker: new MessageBroker({}),
    emailOpts
  });
  return emailService;
}

function send(emailService: EmailService, mail): Promise<{ err: any; result: any }> {
  return new Promise(resolve => {
    emailService._send(mail, (err, result) => resolve({ err, result }));
  });
}

describe('EmailService mailers', function() {
  let levels;

  before(function() {
    levels = transports.map(t => t.level);
    for (const transport of transports) {
      transport.level = 'error';
    }
  });

  after(function() {
    for (const [i, transport] of transports.entries()) {
      transport.level = levels[i];
    }
  });

  describe('nodemailer', function() {
    let smtp;

    beforeEach(async function() {
      smtp = await startSmtpServer();
    });

    afterEach(function(done) {
      smtp.server.close(() => done());
    });

    it('should send through the SMTP server configured in emailOpts', async function() {
      const emailService = await startEmailService({
        mailer: 'nodemailer',
        host: '127.0.0.1',
        port: smtp.port,
        ignoreTLS: true,
        from: 'bws@dummy.net'
      });

      const { err, result } = await send(emailService, email);
      should.not.exist(err);
      result.accepted.should.deep.equal(['copayer1@domain.com']);
      result.rejected.should.deep.equal([]);
      result.envelope.should.deep.equal({ from: 'bws@dummy.net', to: ['copayer1@domain.com'] });
      result.response.should.contain('250 2.0.0 Ok: queued as TEST');
      should.exist(result.messageId);

      smtp.messages.length.should.equal(1);
      const msg = smtp.messages[0];
      msg.from.should.equal('bws@dummy.net');
      msg.to.should.deep.equal(['copayer1@domain.com']);
      msg.data.should.match(/^From: bws@dummy\.net\r$/m);
      msg.data.should.match(/^To: copayer1@domain\.com\r$/m);
      msg.data.should.match(/^Subject: \[test wallet\] New payment received\r$/m);
      msg.data.should.match(/^Content-Type: multipart\/alternative;/m);
      msg.data.should.match(/^Content-Type: text\/plain/m);
      msg.data.should.match(/^Content-Type: text\/html/m);
      const decoded = decodeQuotedPrintable(msg.data);
      decoded.should.contain('A payment of 123,000 bits has been received.');
      // juice inlines the <style> rules
      decoded.should.contain('<p style="color: red;">A payment of 123,000 bits has been received.</p>');
    });

    it('should send a plain text only email', async function() {
      const emailService = await startEmailService({
        mailer: 'nodemailer',
        host: '127.0.0.1',
        port: smtp.port,
        ignoreTLS: true
      });

      const { err } = await send(emailService, { ...email, bodyHtml: null });
      should.not.exist(err);
      smtp.messages.length.should.equal(1);
      const data = smtp.messages[0].data;
      data.should.match(/^Content-Type: text\/plain; charset=utf-8\r$/m);
      data.should.not.contain('multipart/alternative');
      data.should.not.contain('text/html');
      data.should.contain('A payment of 123,000 bits has been received.');
    });

    it('should return the SMTP error when the recipient is refused', async function() {
      const emailService = await startEmailService({
        mailer: 'nodemailer',
        host: '127.0.0.1',
        port: smtp.port,
        ignoreTLS: true
      });

      const { err, result } = await send(emailService, { ...email, to: 'someone@refused.example' });
      should.exist(err);
      should.not.exist(result);
      err.code.should.equal('EENVELOPE');
      err.responseCode.should.equal(550);
      err.response.should.contain('Recipient address rejected');
      err.rejected.should.deep.equal(['someone@refused.example']);
      smtp.messages.length.should.equal(0);
    });

    it('should return the connection error when the SMTP server is unreachable', async function() {
      // A port nothing listens on
      const port = await new Promise<number>(resolve => {
        const s = net.createServer().listen(0, '127.0.0.1', () => {
          const p = (s.address() as net.AddressInfo).port;
          s.close(() => resolve(p));
        });
      });

      const emailService = await startEmailService({
        mailer: 'nodemailer',
        host: '127.0.0.1',
        port,
        ignoreTLS: true
      });

      const { err, result } = await send(emailService, email);
      should.exist(err);
      should.not.exist(result);
      err.code.should.equal('ESOCKET');
      err.command.should.equal('CONN');
      err.message.should.contain('ECONNREFUSED');
    });
  });

  describe('sendgrid', function() {
    let api;

    async function startSendGrid(reply) {
      api = await startHttpServer(reply);
      const emailService = await startEmailService({
        mailer: 'sendgrid',
        sendGridApiKey: 'SG.test-api-key',
        from: 'bws@dummy.net'
      });
      // Point the SendGrid client at the local server
      (sgMail as any).client.setDefaultRequest('baseUrl', `http://127.0.0.1:${api.port}/`);
      return emailService;
    }

    afterEach(function(done) {
      (sgMail as any).client.setDefaultRequest('baseUrl', SENDGRID_BASE_URL);
      api.server.close(() => done());
    });

    it('should send through the SendGrid v3 mail send API', async function() {
      const emailService = await startSendGrid({ status: 202, body: null });

      const { err, result } = await send(emailService, email);
      should.not.exist(err);
      result.statusCode.should.equal(202);

      api.requests.length.should.equal(1);
      const req = api.requests[0];
      req.method.should.equal('POST');
      req.url.should.equal('/v3/mail/send');
      req.headers.authorization.should.equal('Bearer SG.test-api-key');
      req.headers['content-type'].should.contain('application/json');
      req.body.from.should.deep.equal({ email: 'bws@dummy.net' });
      req.body.subject.should.equal('[test wallet] New payment received');
      req.body.personalizations.should.deep.equal([{ to: [{ email: 'copayer1@domain.com' }] }]);
      req.body.content.length.should.equal(2);
      req.body.content[0].should.deep.equal({ type: 'text/plain', value: 'A payment of 123,000 bits has been received.' });
      req.body.content[1].type.should.equal('text/html');
      // juice inlines the <style> rules
      req.body.content[1].value.should.contain('<p style="color: red;">A payment of 123,000 bits has been received.</p>');
    });

    it('should send a plain text only email', async function() {
      const emailService = await startSendGrid({ status: 202, body: null });

      const { err } = await send(emailService, { ...email, bodyHtml: null });
      should.not.exist(err);
      api.requests.length.should.equal(1);
      api.requests[0].body.content.should.deep.equal([
        { type: 'text/plain', value: 'A payment of 123,000 bits has been received.' }
      ]);
    });

    it('should return the API error when SendGrid refuses the email', async function() {
      const emailService = await startSendGrid({
        status: 400,
        body: { errors: [{ message: 'The from address does not match a verified Sender Identity.', field: 'from', help: null }] }
      });

      const { err, result } = await send(emailService, email);
      should.exist(err);
      should.not.exist(result);
      err.code.should.equal(400);
      err.message.should.equal('Bad Request');
      err.response.body.should.deep.equal({
        errors: [{ message: 'The from address does not match a verified Sender Identity.', field: 'from', help: null }]
      });
      err.toString().should.contain('The from address does not match a verified Sender Identity.');
      api.requests.length.should.equal(1);
    });
  });
});
