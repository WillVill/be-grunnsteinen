jest.mock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send: jest.fn() }));

import * as sgMail from '@sendgrid/mail';
import { ConfigService } from '@nestjs/config';
import { EmailService } from './email.service';

describe('EmailService and deleted accounts', () => {
  let service: EmailService;
  const send = sgMail.send as unknown as jest.Mock;

  beforeEach(() => {
    send.mockReset().mockResolvedValue([{ statusCode: 202, headers: {} }]);
    const config = { get: (key: string) => (key === 'sendgrid.apiKey' ? 'SG.test' : 'x') } as unknown as ConfigService;
    service = new EmailService(config);
  });

  it.each([
    'deleted+507f1f77bcf86cd799439011@deleted.invalid',
    'DELETED+507f1f77bcf86cd799439011@Deleted.Invalid',
  ])('never sends to a tombstone address: %s', async (to) => {
    await service.sendEmail(to, 'S', '<p>x</p>');
    await service.sendTemplateEmail(to, 'tpl', {});
    expect(send).not.toHaveBeenCalled();
  });

  it('still sends to a real address', async () => {
    await service.sendEmail('kari@example.com', 'S', '<p>x</p>');
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('EmailService.sendContentReport', () => {
  let service: EmailService;
  const send = sgMail.send as unknown as jest.Mock;

  beforeEach(() => {
    send.mockReset().mockResolvedValue([{ statusCode: 202, headers: {} }]);
    const config = { get: (key: string) => (key === 'sendgrid.apiKey' ? 'SG.test' : 'x') } as unknown as ConfigService;
    service = new EmailService(config);
  });

  const report = {
    targetType: 'post',
    reason: 'harassment',
    excerpt: '<script>alert(1)</script>',
    details: 'a <b>detail</b>',
    webPath: '/posts/1',
  };

  it('escapes user strings and sends one message per recipient', async () => {
    await service.sendContentReport(
      [{ email: 'a@example.com' }, { email: 'b@example.com' }],
      report,
      'Kari <i>Nordmann</i>',
    );
    expect(send).toHaveBeenCalledTimes(2);
    const html: string = send.mock.calls[0][0].html;
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('Kari &lt;i&gt;Nordmann&lt;/i&gt;');
    expect(send.mock.calls[0][0].subject).toBe('Rapportert innhold: Oppslag');
  });

  it('does not reject when a recipient fails', async () => {
    send.mockRejectedValueOnce(new Error('boom')).mockResolvedValue([{ statusCode: 202, headers: {} }]);
    await expect(
      service.sendContentReport([{ email: 'a@example.com' }, { email: 'b@example.com' }], report, 'Kari'),
    ).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('EmailService.sendPasswordChangedEmail', () => {
  const send = sgMail.send as unknown as jest.Mock;

  it('sends Norwegian copy and escapes the name', async () => {
    send.mockReset().mockResolvedValue([{ statusCode: 202, headers: {} }]);
    const config = { get: (key: string) => (key === 'sendgrid.apiKey' ? 'SG.test' : 'x') } as unknown as ConfigService;
    const service = new EmailService(config);

    await service.sendPasswordChangedEmail({
      _id: '507f1f77bcf86cd799439011',
      email: 'kari@example.com',
      firstName: 'Kari<b>',
      lastName: 'Nordmann',
    });

    expect(send).toHaveBeenCalledTimes(1);
    const msg = send.mock.calls[0][0];
    expect(msg.subject).toBe('Passordet ditt er endret');
    expect(msg.html).toContain('Hei Kari&lt;b&gt;,');
    expect(msg.html).toContain('/forgot-password');
    expect(msg.html).not.toContain('Password');
  });
});

describe('EmailService.sendBookingConfirmation', () => {
  const send = sgMail.send as unknown as jest.Mock;
  const config = { get: (key: string) => (key === 'sendgrid.apiKey' ? 'SG.test' : 'x') } as unknown as ConfigService;
  const user = { _id: '507f1f77bcf86cd799439011', email: 'kari@example.com', firstName: 'Kari', lastName: 'N' };
  const booking = { _id: 'b1', resource: { name: 'Selskapslokalet' }, startTime: new Date(), endTime: new Date() };

  beforeEach(() => send.mockReset().mockResolvedValue([{ statusCode: 202, headers: {} }]));

  it('defaults to "Booking bekreftet" with the manage line and link', async () => {
    await new EmailService(config).sendBookingConfirmation(user, booking);
    const msg = send.mock.calls[0][0];
    expect(msg.subject).toBe('Booking bekreftet: Selskapslokalet');
    expect(msg.html).toContain('Trenger du å gjøre endringer?');
    expect(msg.html).toContain('/bookings/b1');
  });

  it('uses the given heading and note, and can leave out the link', async () => {
    await new EmailService(config).sendBookingConfirmation(user, booking, {
      heading: 'Booking godkjent',
      note: 'Frist for avbestilling er 48 timer <før>',
      showBookingLink: false,
    });
    const msg = send.mock.calls[0][0];
    expect(msg.subject).toBe('Booking godkjent: Selskapslokalet');
    expect(msg.html).toContain('Frist for avbestilling er 48 timer &lt;før&gt;');
    expect(msg.html).not.toContain('/bookings/b1');
    expect(msg.html).not.toContain('Trenger du å gjøre endringer?');
  });
});
