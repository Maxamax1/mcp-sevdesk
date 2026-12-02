import assert from 'node:assert/strict';

let count = 0;
// Every request is intercepted before any network access or accounting action.
globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  const url = new URL(request.url);

  // Azure AD client-credentials token
  if (
    url.hostname === 'login.microsoftonline.com' &&
    url.pathname.endsWith('/oauth2/v2.0/token')
  ) {
    return Response.json({
      token_type: 'Bearer',
      expires_in: 3600,
      access_token: 'synthetic-graph-token',
    });
  }

  // Microsoft Graph drive item metadata / content
  if (url.origin === 'https://graph.microsoft.com') {
    assert.equal(request.headers.get('Authorization'), 'Bearer synthetic-graph-token');
    if (url.pathname.includes('/content')) {
      return new Response(Buffer.from('%PDF-1.4 onedrive-fixture'), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="onedrive-fixture.pdf"',
        },
      });
    }
    return Response.json({ name: 'onedrive-fixture.pdf', size: 22 });
  }

  // External HTTPS downloads for upload_voucher_file_from_url / fileUrl
  if (url.origin !== 'https://my.sevdesk.de') {
    assert.equal(url.protocol, 'https:');
    return new Response(Buffer.from('%PDF-1.4 fixture'), {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': 'attachment; filename="from-url.pdf"',
      },
    });
  }

  assert.ok(url.pathname.startsWith('/api/v1/'));
  assert.equal(request.headers.get('Authorization'), 'synthetic-token');
  const contentType = request.headers.get('content-type') ?? '';
  let body = null;
  if (contentType.includes('multipart/form-data')) {
    // Multipart body (voucher PDF upload) – consume without JSON parsing
    await request.arrayBuffer();
    body = '[multipart]';
  } else {
    const bodyText = await request.text();
    if (bodyText) {
      try {
        body = JSON.parse(bodyText);
      } catch {
        body = '[non-json]';
      }
    }
  }
  const path = url.pathname.slice('/api/v1'.length);
  const data = {
    method: request.method,
    path,
    query: Object.fromEntries(url.searchParams),
    body,
    count: ++count,
  };
  if (url.pathname.endsWith('/Contact/999')) {
    return Response.json({ message: 'Synthetic provider error' }, { status: 400 });
  }
  // Fixtures for bookkeeping tools that expect sevdesk `objects` envelopes
  if (/^\/Voucher\/\d+$/.test(path) && request.method === 'GET') {
    return Response.json({
      ...data,
      objects: [
        {
          id: Number(path.split('/')[2]),
          status: 50,
          sumGross: 119,
          sumNet: 100,
          voucherDate: '2026-01-01T00:00:00+01:00',
          creditDebit: 'C',
          currency: 'EUR',
          taxRule: { id: 9 },
          supplierName: 'Fixture Lieferant',
          description: 'RE-1',
          document: { id: 1 },
        },
      ],
    });
  }
  if (path === '/VoucherPos' && request.method === 'GET') {
    return Response.json({
      ...data,
      objects: [
        {
          id: 1,
          objectName: 'VoucherPos',
          taxRate: 19,
          sumGross: 119,
          comment: 'Pos',
          accountDatev: { id: 1 },
        },
      ],
    });
  }
  if (path.startsWith('/ReceiptGuidance/')) {
    return Response.json({ ...data, objects: [] });
  }
  if (path === '/Voucher' && request.method === 'GET') {
    return Response.json({ ...data, objects: [] });
  }
  if (path === '/Voucher/Factory/uploadTempFile' && request.method === 'POST') {
    return Response.json({ ...data, objects: { filename: 'temp-fixture.pdf' } });
  }
  if (path === '/StaticCountry' && request.method === 'GET') {
    return Response.json({
      ...data,
      objects: [
        { id: 1, name: 'Deutschland', code: 'DE' },
        { id: 2, name: 'Irland', nameEn: 'Ireland', code: 'IE' },
      ],
    });
  }
  if (/^\/Voucher\/\d+$/.test(path) && request.method === 'DELETE') {
    return Response.json({ ...data, objects: null });
  }
  return Response.json(data);
};
