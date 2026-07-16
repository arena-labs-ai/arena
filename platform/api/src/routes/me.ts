import type { FastifyInstance } from 'fastify';
import { ApiPrefix } from '../contract.js';
import { requireAuth } from './helpers.js';

export const registerMeRoute = (instance: FastifyInstance): void => {
  instance.get(`${ApiPrefix}/me`, request => {
    const auth = requireAuth(request);
    return {
      sub: auth.sub,
      email: auth.email,
      name: auth.name,
      pictureUrl: auth.pictureUrl,
      role: auth.role,
      isAdmin: auth.isAdmin,
    };
  });
};
