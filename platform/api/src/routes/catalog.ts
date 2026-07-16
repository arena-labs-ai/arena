import type { FastifyInstance } from 'fastify';
import type { LoadedCatalog } from '../catalog.js';
import { ApiPrefix } from '../contract.js';

// Public: the capability menu + size bands are non-sensitive reference data, and
// the lab builder renders them before the user signs in.
export const registerCatalogRoute = (instance: FastifyInstance, catalog: LoadedCatalog): void => {
  instance.get(`${ApiPrefix}/catalog`, () => catalog.catalog);
};
