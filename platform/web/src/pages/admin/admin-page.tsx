import { AdminUsers } from './admin-users.js';
import { Text } from '../../components/bench/text.js';

export const AdminPage = () => (
  <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-4">
    <Text variant="sectionHeading">Admin</Text>
    <AdminUsers />
  </div>
);
