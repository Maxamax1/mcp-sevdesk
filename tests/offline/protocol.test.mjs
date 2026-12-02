import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function connect(t) {
  const client = new Client({ name: 'offline-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: ['--import', './tests/offline/mock-api.mjs', 'dist/index.js'],
    env: {
      PATH: process.env.PATH,
      SEVDESK_API_TOKEN: 'synthetic-token',
      AZURE_TENANT_ID: 'synthetic-tenant',
      AZURE_CLIENT_ID: 'synthetic-client',
      AZURE_CLIENT_SECRET: 'synthetic-secret',
    }, stderr: 'pipe' });
  t.after(() => client.close());
  await client.connect(transport);
  return client;
}

const booking = { amount: 10, date: '1700000000', type: 'N', checkAccountId: 1 };
const cases = [
  ['list_contacts', { name: 'Fixture', limit: 5 }, 'GET', '/Contact'],
  ['get_contact', { contactId: 1 }, 'GET', '/Contact/1'],
  ['create_contact', { name: 'Fixture', categoryId: 3 }, 'POST', '/Contact'],
  ['update_contact', { contactId: 1, name: 'Updated' }, 'PUT', '/Contact/1'],
  ['delete_contact', { contactId: 1 }, 'DELETE', '/Contact/1'],
  ['list_countries', { search: 'Ireland' }, 'GET', '/StaticCountry'],
  ['create_contact_address', { contactId: 1, countryId: 2, city: 'Dublin' }, 'POST', '/ContactAddress'],
  ['list_contact_addresses', { contactId: 1 }, 'GET', '/ContactAddress'],
  ['list_invoices', { status: '200' }, 'GET', '/Invoice'],
  ['get_invoice', { invoiceId: 1 }, 'GET', '/Invoice/1'],
  ['get_invoice_pdf', { invoiceId: 1, preventSendBy: true }, 'GET', '/Invoice/1/getPdf'],
  ['send_invoice_by_email', { invoiceId: 1, toEmail: 'fixture@example.invalid', subject: 'Fixture', text: 'Body', bccEmail: 'bcc@example.invalid' }, 'POST', '/Invoice/1/sendViaEmail'],
  ['mark_invoice_as_sent', { invoiceId: 1 }, 'PUT', '/Invoice/1/sendBy'],
  ['book_invoice', { invoiceId: 1, ...booking }, 'PUT', '/Invoice/1/bookAmount'],
  ['cancel_invoice', { invoiceId: 1 }, 'POST', '/Invoice/1/cancelInvoice'],
  ['list_vouchers', { status: '100', creditDebit: 'D' }, 'GET', '/Voucher'],
  ['get_voucher', { voucherId: 1 }, 'GET', '/Voucher/1'],
  ['book_voucher', { voucherId: 1, ...booking }, 'PUT', '/Voucher/1/bookAmount'],
  ['get_voucher_positions', { voucherId: 1 }, 'GET', '/VoucherPos'],
  ['upload_voucher_file', { fileName: 'fixture.pdf', base64Content: 'Zml4dHVyZQ==' }, 'POST', '/Voucher/Factory/uploadTempFile'],
  ['upload_voucher_file_from_url', { voucherId: 1, url: 'https://example.invalid/beleg.pdf', fileName: 'beleg.pdf' }, 'POST', '/Voucher/Factory/uploadTempFile'],
  ['upload_voucher_file_from_onedrive', { voucherId: 1, driveId: 'drive-fixture', itemId: 'item-fixture', fileName: 'beleg.pdf' }, 'POST', '/Voucher/Factory/uploadTempFile'],
  ['reset_voucher_to_open', { voucherId: 1 }, 'PUT', '/Voucher/1/resetToOpen'],
  ['reset_voucher_to_draft', { voucherId: 1 }, 'PUT', '/Voucher/1/resetToDraft'],
  ['delete_voucher', { voucherId: 1 }, 'DELETE', '/Voucher/1'],
  ['list_check_accounts', {}, 'GET', '/CheckAccount'],
  ['get_check_account', { checkAccountId: 1 }, 'GET', '/CheckAccount/1'],
  ['get_check_account_balance', { checkAccountId: 1, date: '1700000000' }, 'GET', '/CheckAccount/1/getBalanceAtDate'],
  ['list_transactions', { checkAccountId: 1, isBooked: false }, 'GET', '/CheckAccountTransaction'],
  ['get_transaction', { transactionId: 1 }, 'GET', '/CheckAccountTransaction/1'],
  ['create_transaction', { checkAccountId: 1, amount: 10, valueDate: '2026-01-01' }, 'POST', '/CheckAccountTransaction'],
  ['list_parts', {}, 'GET', '/Part'],
  ['get_part', { partId: 1 }, 'GET', '/Part/1'],
  ['create_part', { name: 'Fixture', priceGross: 12.5 }, 'POST', '/Part'],
  ['update_part', { partId: 1, stock: 0, stockEnabled: false, priceNet: 0 }, 'PUT', '/Part/1'],
  ['get_part_stock', { partId: 1 }, 'GET', '/Part/1/getStock'],
  ['list_tags', {}, 'GET', '/Tag'],
  ['get_tag', { tagId: 1 }, 'GET', '/Tag/1'],
  ['create_tag', { name: 'Fixture', objectId: 1, objectName: 'Invoice' }, 'POST', '/Tag/Factory/create'],
  ['update_tag', { tagId: 1, name: 'Updated' }, 'PUT', '/Tag/1'],
  ['delete_tag', { tagId: 1 }, 'DELETE', '/Tag/1'],
  ['list_tag_relations', {}, 'GET', '/TagRelation'],
  ['create_invoice', {
    contactId: 1,
    contactPersonId: 1,
    address: 'Fixture GmbH\nTeststr. 1\n12345 Berlin',
    addressCountryId: 1,
    positions: [{ name: 'Leistung', quantity: 1, price: 100 }],
  }, 'POST', '/Invoice/Factory/saveInvoice'],
  ['create_order', {
    contactId: 1,
    contactPersonId: 1,
    address: 'Fixture GmbH\nTeststr. 1\n12345 Berlin',
    addressCountryId: 1,
    orderNumber: 'AN-1000',
    positions: [{ name: 'Leistung', quantity: 1, price: 100 }],
  }, 'POST', '/Order/Factory/saveOrder'],
  ['list_orders', { orderType: 'AN', status: '100' }, 'GET', '/Order'],
  ['get_order', { orderId: 1 }, 'GET', '/Order/1'],
  ['get_order_pdf', { orderId: 1 }, 'GET', '/Order/1/getPdf'],
  ['create_invoice_from_order', { orderId: 1 }, 'POST', '/Invoice/Factory/createInvoiceFromOrder'],
  ['list_units', {}, 'GET', '/Unity'],
  ['list_users', {}, 'GET', '/SevUser'],
  ['approve_voucher', { voucherId: 1 }, 'POST', '/Voucher/Factory/saveVoucher'],
  ['complete_voucher', {
    voucherId: 1,
    supplierName: 'Fixture Lieferant',
    positions: [{ accountDatevId: 1, amount: 119, taxRate: 19 }],
  }, 'POST', '/Voucher/Factory/saveVoucher'],
  ['create_voucher', {
    supplierName: 'Fixture Lieferant',
    positions: [{ accountDatevId: 1, amount: 119, taxRate: 19 }],
  }, 'POST', '/Voucher/Factory/saveVoucher'],
  ['list_booking_accounts', { kind: 'expense' }, 'GET', '/ReceiptGuidance/forExpense'],
  ['list_open_transactions', { checkAccountId: 1 }, 'GET', '/CheckAccountTransaction'],
  ['voucher_worklist', { status: '50', limit: 5 }, 'GET', '/Voucher'],
];

test('all tools preserve discovery and authenticated HTTP dispatch after the Zod update', async t => {
  const client = await connect(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(x => x.name).sort(), cases.map(x => x[0]).sort());
  const schema = name => tools.find(x => x.name === name).inputSchema;
  assert.deepEqual(schema('list_invoices').properties.status.enum, ['100', '200', '1000']);
  assert.deepEqual(schema('create_tag').properties.objectName.enum, ['Invoice', 'Voucher', 'Order', 'CreditNote']);
  assert.deepEqual(schema('book_invoice').properties.type.enum, ['N', 'CB', 'CF', 'O', 'OF', 'MF', 'C']);
  assert.deepEqual(schema('get_contact').required, ['contactId']);
  assert.equal(schema('list_contacts').required, undefined);
  assert.deepEqual(schema('create_invoice').properties.taxRule.enum, ['1', '2', '3', '4', '5', '11']);
  assert.equal(schema('create_invoice').properties.positions.type, 'array');
  assert.equal(schema('create_invoice').properties.positions.items.type, 'object');
  assert.ok(schema('create_order').properties.orderType.description);
  assert.deepEqual(schema('list_booking_accounts').properties.kind.enum, ['expense', 'revenue', 'all']);
  for (const [name, args, method, path] of cases) {
    const response = await client.callTool({ name, arguments: args });
    assert.ok(!response.isError, name + ': ' + JSON.stringify(response));
    const result = JSON.parse(response.content[0].text);
    if (name === 'get_order') {
      assert.equal(result.order.method, 'GET', name);
      assert.equal(result.order.path, '/Order/1', name);
      assert.equal(result.positions.method, 'GET', name);
      assert.equal(result.positions.path, '/Order/1/getPositions', name);
      continue;
    }
    if (name === 'list_booking_accounts' || name === 'voucher_worklist' || name === 'list_open_transactions') {
      assert.ok(Array.isArray(result), name);
      continue;
    }
    if (name === 'complete_voucher' || name === 'approve_voucher') {
      assert.equal(result.ergebnis, name === 'approve_voucher' ? 'freigegeben' : 'gespeichert', name);
      assert.equal(result.beleg.id, 1, name);
      continue;
    }
    if (name === 'upload_voucher_file') {
      assert.equal(result.ergebnis, 'hochgeladen');
      assert.equal(result.filename, 'temp-fixture.pdf');
      continue;
    }
    if (name === 'upload_voucher_file_from_url' || name === 'upload_voucher_file_from_onedrive') {
      assert.equal(result.ergebnis, 'angehängt');
      assert.equal(result.voucherId, 1);
      assert.equal(result.filename, 'temp-fixture.pdf');
      continue;
    }
    if (name === 'reset_voucher_to_open' || name === 'reset_voucher_to_draft') {
      assert.equal(result.voucherId, 1);
      assert.match(result.ergebnis, /zurückgesetzt/);
      continue;
    }
    if (name === 'delete_voucher') {
      assert.equal(result.ergebnis, 'gelöscht');
      assert.equal(result.voucherId, 1);
      continue;
    }
    if (name === 'list_countries') {
      assert.ok(Array.isArray(result), name);
      assert.ok(result.some(c => c.code === 'IE' || /ireland|irland/i.test(String(c.name))), name);
      continue;
    }
    assert.equal(result.method, method, name);
    assert.equal(result.path, path, name);
    if (name === 'create_contact') assert.deepEqual(result.body.category, { id: 3, objectName: 'Category' });
    if (name === 'book_invoice' || name === 'book_voucher') {
      assert.equal(result.body.amount, 10);
      assert.deepEqual(result.body.checkAccount, { id: 1, objectName: 'CheckAccount' });
    }
    if (name === 'send_invoice_by_email') assert.equal(result.body.bccEmail, args.bccEmail);
    if (name === 'mark_invoice_as_sent') assert.equal(result.query.sendType, 'VM');
    if (name === 'update_part') assert.deepEqual(result.body, { stock: 0, stockEnabled: false, priceNet: '0' });
    if (name === 'create_part') assert.equal(result.body.priceGross, '12.5');
    if (name === 'list_transactions') assert.equal(result.query.isBooked, 'false');
    if (name === 'create_invoice') {
      assert.equal(result.body.invoice.taxRule.objectName, 'TaxRule');
      assert.equal(result.body.invoicePosSave.length, 1);
      assert.equal(result.body.invoicePosSave[0].price, 100);
    }
    if (name === 'create_order') {
      assert.equal(result.body.order.orderNumber, 'AN-1000');
      assert.equal(result.body.orderPosSave[0].objectName, 'OrderPos');
    }
    if (name === 'create_invoice_from_order') {
      assert.deepEqual(result.body.order, { id: 1, objectName: 'Order' });
    }
    if (name === 'create_voucher') {
      assert.equal(result.body.voucher.objectName, 'Voucher');
      assert.equal(result.body.voucherPosSave.length, 1);
      assert.equal(result.body.voucherPosSave[0].accountDatev.id, 1);
    }
  }
});

test('invalid inputs and enum values fail before HTTP with structured parameter errors', async t => {
  const client = await connect(t);
  for (const [name, args] of [
    ['get_contact', { contactId: 'wrong' }],
    ['create_contact', {}],
    ['list_invoices', { status: 'invalid' }],
    ['create_tag', { name: 'Fixture', objectId: 1, objectName: 'Invalid' }],
    ['book_invoice', { invoiceId: 1, ...booking, amount: 'wrong' }],
  ]) {
    await assert.rejects(client.callTool({ name, arguments: args }), error => {
      assert.equal(error.code, -32602);
      assert.match(error.message, /Invalid parameters/);
      return true;
    });
  }
  await assert.rejects(client.callTool({ name: 'unknown_tool', arguments: {} }), /Unknown tool/);
  const response = await client.callTool({ name: 'get_contact', arguments: { contactId: 1 } });
  assert.equal(JSON.parse(response.content[0].text).count, 1);
});

test('provider errors retain the error response without leaking the synthetic token', async t => {
  const client = await connect(t);
  const response = await client.callTool({ name: 'get_contact', arguments: { contactId: 999 } });
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /Synthetic provider error/);
  assert.ok(!JSON.stringify(response).includes('synthetic-token'));
});
