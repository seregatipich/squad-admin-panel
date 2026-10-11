import { pgTable, text } from 'drizzle-orm/pg-core';

export const VEHICLE_CLASSES = [
  'APC',
  'IFV',
  'MBT',
  'Recon',
  'Heli',
  'Logi',
  'Transport',
  'Boat',
  'Emplacement',
  'Other',
] as const;
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];

export const vehicleCatalog = pgTable('vehicle_catalog', {
  assetId: text('asset_id').primaryKey(),
  nameEn: text('name_en').notNull(),
  nameRu: text('name_ru').notNull(),
  vehicleClass: text('vehicle_class').notNull(),
  icon: text('icon'),
});

export type VehicleCatalogRow = typeof vehicleCatalog.$inferSelect;
export type NewVehicleCatalog = typeof vehicleCatalog.$inferInsert;
