// Seed demo data so the API runs end-to-end. Re-runnable: wipes the relevant tables first.
// Usage: npm run seed
import { db, migrate } from './index';
import { hashPassword } from '../lib/crypto';

migrate();

const DEMO_PASSWORD = 'Password123!';

const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

function reset(): void {
  // Order matters for FKs. Supervisor children first, then the login/admin core.
  db.exec('DELETE FROM tour_stops;');
  db.exec('DELETE FROM wave_orders;'); // references tours.assigned_tour_id → delete before tours
  db.exec('DELETE FROM tours;');
  db.exec('DELETE FROM shipments;');
  db.exec('DELETE FROM manifests;');
  db.exec('DELETE FROM waves;');
  db.exec('DELETE FROM routing_strategies;');
  db.exec('DELETE FROM wave_windows;');
  db.exec('DELETE FROM book_shelf;');
  db.exec('DELETE FROM totes;');
  db.exec('DELETE FROM shelf_locations;');
  db.exec('DELETE FROM cartons;');
  db.exec('DELETE FROM zones;');
  db.exec('DELETE FROM warehouses;');
  db.exec('DELETE FROM order_lines;');
  db.exec('DELETE FROM orders;');
  db.exec('DELETE FROM customers;');
  db.exec('DELETE FROM audit_log;');
  db.exec('DELETE FROM sessions;');
  db.exec('DELETE FROM user_roles;');
  db.exec('DELETE FROM devices;');
  db.exec('DELETE FROM stations;');
  db.exec('DELETE FROM roles;');
  db.exec('DELETE FROM books;');
  db.exec('DELETE FROM carriers;');
  db.exec('DELETE FROM users;');
  db.exec(
    "DELETE FROM sqlite_sequence WHERE name IN ('users','roles','user_roles','devices','stations','audit_log','carriers','customers','orders','order_lines','warehouses','zones','shelf_locations','cartons','totes','wave_windows','routing_strategies','waves','wave_orders','tours','tour_stops','manifests','shipments');",
  );

  // Carriers (seeded master data — Add Order dropdown, api-spec-admin.md §3.1)
  const insCarrier = db.prepare(
    'INSERT INTO carriers (carrier_code, carrier_name, is_active) VALUES (?, ?, ?)',
  );
  insCarrier.run('FLASH', 'Flash', 1);
  insCarrier.run('KERRY', 'Kerry', 1);
  insCarrier.run('JNT', 'J&T', 1);
  insCarrier.run('THAIPOST', 'Thai Post', 1);
  insCarrier.run('BEST', 'Best Express', 1);
  insCarrier.run('NINJA', 'Ninja', 1);
  insCarrier.run('LEGACY', 'Legacy Courier (retired)', 0); // inactive → excluded from dropdown

  // Book Catalog (read-only master data — auto-fill title/price, §3.2)
  const insBook = db.prepare(`
    INSERT INTO books (isbn13, title, author, publisher, unit_price, weight_g, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insBook.run('9780132350884', 'Clean Code', 'Robert C. Martin', 'Prentice Hall', 1290.0, 350, 1);
  insBook.run('9780201616224', 'The Pragmatic Programmer', 'Hunt & Thomas', 'Addison-Wesley', 1290.0, 400, 1);
  insBook.run('9780201633610', 'Design Patterns', 'Gang of Four', 'Addison-Wesley', 1590.0, 500, 1);
  insBook.run('9780134685991', 'Effective Java', 'Joshua Bloch', 'Addison-Wesley', 1450.0, 450, 1);
  insBook.run('9781491950357', 'Building Microservices', 'Sam Newman', "O'Reilly", 1390.0, 480, 0); // inactive title

  // Roles
  const insRole = db.prepare(
    'INSERT INTO roles (role_code, role_name, description, is_active) VALUES (?, ?, ?, 1)',
  );
  insRole.run('picker', 'Picker', 'Pick items on the handheld.');
  insRole.run('packer', 'Packer', 'Pack and label orders at the bench.');
  insRole.run('supervisor', 'Supervisor', 'Monitor waves and approvals.');
  insRole.run('admin', 'Admin', 'Administer users, roles, and devices.');

  const roleId: Record<string, number> = {};
  for (const r of db.prepare('SELECT role_id, role_code FROM roles').all() as Array<{
    role_id: number;
    role_code: string;
  }>) {
    roleId[r.role_code] = r.role_id;
  }

  // Users
  const insUser = db.prepare(`
    INSERT INTO users (ad_username, display_name, email, employee_code, password_hash, status)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const pw = hashPassword(DEMO_PASSWORD);
  const users: Array<[string, string, string, string, string]> = [
    ['jdoe',    'Jane Doe',     'jane.doe@warehouse.local',   'EMP-1024', 'active'],
    ['apacker', 'Alan Packer',  'alan.packer@warehouse.local','EMP-1041', 'active'],
    ['ssmith',  'Sam Smith',    'sam.smith@warehouse.local',  'EMP-1077', 'active'],
    ['mlopez',  'M. Lopez',     'm.lopez@warehouse.local',    'EMP-1101', 'active'],
    ['kwong',   'K. Wong',      'k.wong@warehouse.local',     'EMP-1102', 'active'],
    ['admin',   'System Admin', 'admin@warehouse.local',      'EMP-0001', 'active'],
    ['norole',  'No Role User', 'norole@warehouse.local',     'EMP-1099', 'active'],
    ['olduser', 'Former Staff', 'former@warehouse.local',     'EMP-0900', 'disabled'],
  ];
  for (const [u, name, email, code, status] of users) {
    insUser.run(u, name, email, code, pw, status);
  }

  const userId: Record<string, number> = {};
  for (const u of db.prepare('SELECT user_id, ad_username FROM users').all() as Array<{
    user_id: number;
    ad_username: string;
  }>) {
    userId[u.ad_username] = u.user_id;
  }

  // Role assignments
  const insUR = db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)');
  insUR.run(userId.jdoe, roleId.picker);
  insUR.run(userId.jdoe, roleId.supervisor);
  insUR.run(userId.apacker, roleId.packer);
  insUR.run(userId.ssmith, roleId.supervisor);
  insUR.run(userId.mlopez, roleId.picker);
  insUR.run(userId.kwong, roleId.picker);
  insUR.run(userId.admin, roleId.admin);
  insUR.run(userId.olduser, roleId.picker);
  // norole: intentionally no rows → drives the no-role error state (AC 5)

  // Station + devices
  db.prepare(
    'INSERT INTO stations (station_code, printer_id, scale_id, is_online) VALUES (?, ?, ?, 1)',
  ).run('PACK-01', 'ZEBRA-ZPL-01', 'SCALE-01');
  const stationId = (
    db.prepare("SELECT station_id FROM stations WHERE station_code='PACK-01'").get() as {
      station_id: number;
    }
  ).station_id;

  const insDev = db.prepare(`
    INSERT INTO devices (device_code, device_type, station_id, is_registered, status)
    VALUES (?, ?, ?, ?, ?)
  `);
  insDev.run('HH-014', 'handheld', null, 1, 'active');     // registered handheld
  insDev.run('PB-002', 'mobile', stationId, 1, 'active');  // packer bench device
  insDev.run('RETIRED-1', 'handheld', null, 1, 'retired'); // retired → 403
  insDev.run('UNREG-9', 'web', null, 0, 'active');         // not registered → 403

  // ── Supervisor master data (data-dictionary-supervisor.md) ────────────────

  const carrierId: Record<string, number> = {};
  for (const c of db.prepare('SELECT carrier_id, carrier_code FROM carriers').all() as Array<{
    carrier_id: number;
    carrier_code: string;
  }>) {
    carrierId[c.carrier_code] = c.carrier_id;
  }

  // Warehouse + zones (precondition 4).
  const whId = Number(
    db
      .prepare('INSERT INTO warehouses (warehouse_code, name, is_active) VALUES (?, ?, 1)')
      .run('WH-BKK-01', 'Bangkok Distribution Centre').lastInsertRowid,
  );
  const insZone = db.prepare(
    'INSERT INTO zones (zone_code, warehouse_id, zone_type, is_active) VALUES (?, ?, ?, 1)',
  );
  const pickZoneId = Number(insZone.run('Z-PICK-A', whId, 'pick').lastInsertRowid);
  insZone.run('Z-PACK', whId, 'pack');
  insZone.run('Z-DISPATCH', whId, 'dispatch');

  // Shelf locations + book→shelf map (drives tour stop ordering).
  const insShelf = db.prepare(
    'INSERT INTO shelf_locations (location_code, zone_id, aisle, bay, level, is_active) VALUES (?, ?, ?, ?, ?, 1)',
  );
  const shelfId: Record<string, number> = {};
  const shelves: Array<[string, string, string, string]> = [
    ['A-01-03', '01', '03', '1'],
    ['A-02-11', '02', '11', '1'],
    ['A-03-05', '03', '05', '2'],
    ['A-04-02', '04', '02', '1'],
    ['A-05-09', '05', '09', '3'],
  ];
  for (const [code, aisle, bay, level] of shelves) {
    shelfId[code] = Number(insShelf.run(code, pickZoneId, aisle, bay, level).lastInsertRowid);
  }
  const insBookShelf = db.prepare(
    'INSERT INTO book_shelf (isbn13, shelf_location_id) VALUES (?, ?)',
  );
  insBookShelf.run('9780132350884', shelfId['A-01-03']);
  insBookShelf.run('9780201616224', shelfId['A-02-11']);
  insBookShelf.run('9780201633610', shelfId['A-03-05']);
  insBookShelf.run('9780134685991', shelfId['A-04-02']);
  insBookShelf.run('9781491950357', shelfId['A-05-09']);

  // Cartons + totes (read-only Master Data, AC 17).
  const insCarton = db.prepare(
    'INSERT INTO cartons (carton_code, inner_l_mm, inner_w_mm, inner_h_mm, max_weight_g, is_active) VALUES (?, ?, ?, ?, ?, 1)',
  );
  insCarton.run('CTN-S', 250, 200, 100, 5000);
  insCarton.run('CTN-M', 350, 280, 180, 10000);
  insCarton.run('CTN-L', 450, 350, 250, 20000);
  const insTote = db.prepare(
    'INSERT INTO totes (tote_code, status, current_zone_id) VALUES (?, ?, ?)',
  );
  insTote.run('TOTE-001', 'available', pickZoneId);
  insTote.run('TOTE-002', 'in_use', pickZoneId);
  insTote.run('TOTE-003', 'available', pickZoneId);

  // Wave windows per carrier (read-only, AC 10).
  const insWindow = db.prepare(
    'INSERT INTO wave_windows (carrier_id, window_start, window_end, days_of_week, is_active) VALUES (?, ?, ?, ?, ?)',
  );
  insWindow.run(carrierId.FLASH, '06:00', '10:00', 'Mon-Fri', 1);
  insWindow.run(carrierId.KERRY, '08:00', '12:00', 'Mon-Fri', 1);
  insWindow.run(carrierId.JNT, '10:00', '14:00', 'Mon-Sat', 1);
  insWindow.run(carrierId.THAIPOST, '13:00', '16:00', 'Mon-Fri', 0); // inactive window

  // Active routing strategy (ACO) — applies to the next wave (AC 11).
  db.prepare(`
    INSERT INTO routing_strategies
      (strategy_type, is_active, aco_ants, aco_iterations, aco_evaporation, updated_by, updated_at)
    VALUES ('aco', 1, 30, 200, 0.350, ?, ?)
  `).run(userId.ssmith, nowIso());

  // Customers + released orders so the Wave Builder has candidates.
  const insCustomer = db.prepare(
    'INSERT INTO customers (customer_name, phone, email) VALUES (?, ?, ?)',
  );
  const insOrder = db.prepare(`
    INSERT INTO orders
      (order_number, customer_id, sales_channel, carrier_id, payment_method, payment_status,
       status, line_count, order_total, shipping_address, released_at, created_by)
    VALUES (?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insOLine = db.prepare(`
    INSERT INTO order_lines
      (order_id, line_number, isbn13, title, unit_price, qty, line_subtotal, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
  `);
  const bookPrice: Record<string, [string, number]> = {
    '9780132350884': ['Clean Code', 1290.0],
    '9780201616224': ['The Pragmatic Programmer', 1290.0],
    '9780201633610': ['Design Patterns', 1590.0],
    '9780134685991': ['Effective Java', 1450.0],
  };
  function makeOrder(
    num: string,
    cust: [string, string, string],
    carrier: number,
    status: string,
    lines: Array<[string, number]>,
    handoff?: 'packed' | 'staged',
  ): number {
    const custId = Number(insCustomer.run(cust[0], cust[1], cust[2]).lastInsertRowid);
    const total = lines.reduce((s, [isbn, qty]) => s + bookPrice[isbn][1] * qty, 0);
    const orderId = Number(
      insOrder.run(
        num,
        custId,
        carrier,
        'cod',
        'cod',
        status,
        lines.length,
        total,
        '199/22 Sukhumvit Rd, Khlong Toei, Bangkok 10110',
        nowIso(),
        userId.admin,
      ).lastInsertRowid,
    );
    lines.forEach(([isbn, qty], i) => {
      const [title, price] = bookPrice[isbn];
      insOLine.run(orderId, i + 1, isbn, title, price, qty, price * qty);
    });
    // Packed orders get a shipment row for the manifest + dashboard KPIs.
    if (status === 'packed' && handoff) {
      db.prepare(`
        INSERT INTO shipments (order_id, carrier_id, carton_count, carrier_handoff_state, packed_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(orderId, carrier, 1, handoff, nowIso());
    }
    return orderId;
  }

  // Four released orders on Flash → Wave Builder candidates.
  makeOrder('SO-10001', ['A. Nguyen', '0812000001', 'a.nguyen@example.com'], carrierId.FLASH, 'released', [
    ['9780132350884', 1],
    ['9780201616224', 2],
  ]);
  makeOrder('SO-10002', ['B. Tan', '0812000002', 'b.tan@example.com'], carrierId.FLASH, 'released', [
    ['9780201633610', 1],
  ]);
  makeOrder('SO-10003', ['C. Park', '0812000003', 'c.park@example.com'], carrierId.FLASH, 'released', [
    ['9780134685991', 1],
    ['9780132350884', 1],
  ]);
  makeOrder('SO-10004', ['D. Silva', '0812000004', 'd.silva@example.com'], carrierId.KERRY, 'released', [
    ['9780201616224', 1],
  ]);

  // Packed shipments on Flash → Daily Manifest build/sign + Packed Cartons tile.
  makeOrder('SO-20001', ['E. Brown', '0812000005', 'e.brown@example.com'], carrierId.FLASH, 'packed', [
    ['9780132350884', 1],
  ], 'packed');
  makeOrder('SO-20002', ['F. Davis', '0812000006', 'f.davis@example.com'], carrierId.FLASH, 'packed', [
    ['9780201633610', 1],
  ], 'packed');
  // Staged shipment → Ready to Dispatch tile.
  makeOrder('SO-20003', ['G. Evans', '0812000007', 'g.evans@example.com'], carrierId.KERRY, 'packed', [
    ['9780134685991', 1],
  ], 'staged');
}

db.exec('BEGIN');
try {
  reset();
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}

console.log('Seed complete.');
console.log(`Demo password for all users: ${DEMO_PASSWORD}`);
console.table(
  db
    .prepare(`
      SELECT u.ad_username AS username, u.status,
             COALESCE(GROUP_CONCAT(r.role_code, ', '), '(none)') AS roles
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.user_id
      LEFT JOIN roles r ON r.role_id = ur.role_id
      GROUP BY u.user_id
      ORDER BY u.user_id
    `)
    .all(),
);
