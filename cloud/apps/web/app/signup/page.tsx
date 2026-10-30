import Link from 'next/link';
import { AuthLayout } from '@/components/auth-layout';
import { SignupForm } from '@/components/signup-form';

export default function SignupPage() {
  return (
    <AuthLayout
      title="Crea tu cuenta"
      subtitle="Una cuenta, una organización. Después podrás invitar a tu equipo."
      footer={
        <>
          ¿Ya tienes cuenta?{' '}
          <Link href="/login" className="font-medium text-accenttxt hover:underline">
            Entra
          </Link>
        </>
      }
    >
      <SignupForm />
    </AuthLayout>
  );
}
