import { LogOut, ShieldX } from 'lucide-react';
import { Button } from '../../components/ui/button.js';
import { Card, CardContent } from '../../components/ui/card.js';
import { Typography } from '../../components/ui/typography.js';
import { useOidc } from '../../lib/oidc.js';

type Props = {
  email: string | null;
};

export const AccessDeniedScreen = ({ email }: Props) => {
  const { logout } = useOidc({ assert: 'user logged in' });
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-6">
      <div className="flex items-center gap-3">
        <ShieldX className="size-6 text-bench-warn" />
        <Typography variant="textBigInfo">Access denied</Typography>
      </div>
      <Card>
        <CardContent className="gap-4">
          <Typography variant="textNormal">Your email isn't on the allowlist for this environment.</Typography>
          {email !== null && <Typography variant="textCaption">Signed in as {email}</Typography>}
          <Button
            variant="outline"
            onClick={() => {
              void logout({ redirectTo: 'home' });
            }}
          >
            <LogOut className="size-4" />
            Logout
          </Button>
        </CardContent>
      </Card>
    </div>
  );
};
