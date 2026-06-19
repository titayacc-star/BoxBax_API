import { relations } from "drizzle-orm/relations";
import { users, userRoles, roles, stations, devices, sessions, auditLog, orders, carriers, customers, books, orderLines, warehouses, zones, shelfLocations, bookShelf, totes, waveWindows, routingStrategies, waves, tours, waveOrders, tourStops, manifests, shipments } from "./schema";

export const userRolesRelations = relations(userRoles, ({one}) => ({
	user_assignedBy: one(users, {
		fields: [userRoles.assignedBy],
		references: [users.userId],
		relationName: "userRoles_assignedBy_users_userId"
	}),
	role: one(roles, {
		fields: [userRoles.roleId],
		references: [roles.roleId]
	}),
	user_userId: one(users, {
		fields: [userRoles.userId],
		references: [users.userId],
		relationName: "userRoles_userId_users_userId"
	}),
}));

export const usersRelations = relations(users, ({many}) => ({
	userRoles_assignedBy: many(userRoles, {
		relationName: "userRoles_assignedBy_users_userId"
	}),
	userRoles_userId: many(userRoles, {
		relationName: "userRoles_userId_users_userId"
	}),
	sessions: many(sessions),
	auditLogs: many(auditLog),
	orders: many(orders),
	routingStrategies: many(routingStrategies),
	waves: many(waves),
	tours: many(tours),
	manifests_signedBy: many(manifests, {
		relationName: "manifests_signedBy_users_userId"
	}),
	manifests_builtBy: many(manifests, {
		relationName: "manifests_builtBy_users_userId"
	}),
}));

export const rolesRelations = relations(roles, ({many}) => ({
	userRoles: many(userRoles),
}));

export const devicesRelations = relations(devices, ({one, many}) => ({
	station: one(stations, {
		fields: [devices.stationId],
		references: [stations.stationId]
	}),
	sessions: many(sessions),
	auditLogs: many(auditLog),
}));

export const stationsRelations = relations(stations, ({many}) => ({
	devices: many(devices),
}));

export const sessionsRelations = relations(sessions, ({one}) => ({
	device: one(devices, {
		fields: [sessions.deviceId],
		references: [devices.deviceId]
	}),
	user: one(users, {
		fields: [sessions.userId],
		references: [users.userId]
	}),
}));

export const auditLogRelations = relations(auditLog, ({one}) => ({
	device: one(devices, {
		fields: [auditLog.deviceId],
		references: [devices.deviceId]
	}),
	user: one(users, {
		fields: [auditLog.actorUserId],
		references: [users.userId]
	}),
}));

export const ordersRelations = relations(orders, ({one, many}) => ({
	user: one(users, {
		fields: [orders.createdBy],
		references: [users.userId]
	}),
	carrier: one(carriers, {
		fields: [orders.carrierId],
		references: [carriers.carrierId]
	}),
	customer: one(customers, {
		fields: [orders.customerId],
		references: [customers.customerId]
	}),
	orderLines: many(orderLines),
	waveOrders: many(waveOrders),
	tourStops: many(tourStops),
	shipments: many(shipments),
}));

export const carriersRelations = relations(carriers, ({many}) => ({
	orders: many(orders),
	waveWindows: many(waveWindows),
	waves: many(waves),
	manifests: many(manifests),
	shipments: many(shipments),
}));

export const customersRelations = relations(customers, ({many}) => ({
	orders: many(orders),
}));

export const orderLinesRelations = relations(orderLines, ({one}) => ({
	book: one(books, {
		fields: [orderLines.isbn13],
		references: [books.isbn13]
	}),
	order: one(orders, {
		fields: [orderLines.orderId],
		references: [orders.orderId]
	}),
}));

export const booksRelations = relations(books, ({many}) => ({
	orderLines: many(orderLines),
	bookShelves: many(bookShelf),
}));

export const zonesRelations = relations(zones, ({one, many}) => ({
	warehouse: one(warehouses, {
		fields: [zones.warehouseId],
		references: [warehouses.warehouseId]
	}),
	shelfLocations: many(shelfLocations),
	totes: many(totes),
}));

export const warehousesRelations = relations(warehouses, ({many}) => ({
	zones: many(zones),
}));

export const shelfLocationsRelations = relations(shelfLocations, ({one, many}) => ({
	zone: one(zones, {
		fields: [shelfLocations.zoneId],
		references: [zones.zoneId]
	}),
	bookShelves: many(bookShelf),
	tourStops: many(tourStops),
}));

export const bookShelfRelations = relations(bookShelf, ({one}) => ({
	shelfLocation: one(shelfLocations, {
		fields: [bookShelf.shelfLocationId],
		references: [shelfLocations.shelfLocationId]
	}),
	book: one(books, {
		fields: [bookShelf.isbn13],
		references: [books.isbn13]
	}),
}));

export const totesRelations = relations(totes, ({one}) => ({
	zone: one(zones, {
		fields: [totes.currentZoneId],
		references: [zones.zoneId]
	}),
}));

export const waveWindowsRelations = relations(waveWindows, ({one, many}) => ({
	carrier: one(carriers, {
		fields: [waveWindows.carrierId],
		references: [carriers.carrierId]
	}),
	waves: many(waves),
}));

export const routingStrategiesRelations = relations(routingStrategies, ({one, many}) => ({
	user: one(users, {
		fields: [routingStrategies.updatedBy],
		references: [users.userId]
	}),
	waves: many(waves),
}));

export const wavesRelations = relations(waves, ({one, many}) => ({
	user: one(users, {
		fields: [waves.approvedBy],
		references: [users.userId]
	}),
	routingStrategy: one(routingStrategies, {
		fields: [waves.routingStrategyId],
		references: [routingStrategies.routingStrategyId]
	}),
	waveWindow: one(waveWindows, {
		fields: [waves.waveWindowId],
		references: [waveWindows.waveWindowId]
	}),
	carrier: one(carriers, {
		fields: [waves.carrierId],
		references: [carriers.carrierId]
	}),
	waveOrders: many(waveOrders),
	tours: many(tours),
}));

export const waveOrdersRelations = relations(waveOrders, ({one}) => ({
	tour: one(tours, {
		fields: [waveOrders.assignedTourId],
		references: [tours.tourId]
	}),
	order: one(orders, {
		fields: [waveOrders.orderId],
		references: [orders.orderId]
	}),
	wave: one(waves, {
		fields: [waveOrders.waveId],
		references: [waves.waveId]
	}),
}));

export const toursRelations = relations(tours, ({one, many}) => ({
	waveOrders: many(waveOrders),
	user: one(users, {
		fields: [tours.pickerUserId],
		references: [users.userId]
	}),
	wave: one(waves, {
		fields: [tours.waveId],
		references: [waves.waveId]
	}),
	tourStops: many(tourStops),
}));

export const tourStopsRelations = relations(tourStops, ({one}) => ({
	order: one(orders, {
		fields: [tourStops.orderId],
		references: [orders.orderId]
	}),
	shelfLocation: one(shelfLocations, {
		fields: [tourStops.shelfLocationId],
		references: [shelfLocations.shelfLocationId]
	}),
	tour: one(tours, {
		fields: [tourStops.tourId],
		references: [tours.tourId]
	}),
}));

export const manifestsRelations = relations(manifests, ({one, many}) => ({
	user_signedBy: one(users, {
		fields: [manifests.signedBy],
		references: [users.userId],
		relationName: "manifests_signedBy_users_userId"
	}),
	user_builtBy: one(users, {
		fields: [manifests.builtBy],
		references: [users.userId],
		relationName: "manifests_builtBy_users_userId"
	}),
	carrier: one(carriers, {
		fields: [manifests.carrierId],
		references: [carriers.carrierId]
	}),
	shipments: many(shipments),
}));

export const shipmentsRelations = relations(shipments, ({one}) => ({
	manifest: one(manifests, {
		fields: [shipments.manifestId],
		references: [manifests.manifestId]
	}),
	carrier: one(carriers, {
		fields: [shipments.carrierId],
		references: [carriers.carrierId]
	}),
	order: one(orders, {
		fields: [shipments.orderId],
		references: [orders.orderId]
	}),
}));