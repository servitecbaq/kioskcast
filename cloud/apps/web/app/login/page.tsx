import Link from 'next/link';
import { AuthLayout } from '@/components/auth-layout';
import { LoginForm } from '@/components/login-form';

export default function LoginPage() {
  return (
    <AuthLayout
      title="Entrar"
      subtitle="Tu organización y todas tus pantallas, en un solo sitio."
      footer={
        <>
          ¿Todavía no tienes cuenta?{' '}
          <Link href="/signup" className="font-medium text-accenttxt hover:underline">
            Créala
          </Link>
        </>
      }
    >
      <LoginForm />
    </AuthLayout>
  );
}
