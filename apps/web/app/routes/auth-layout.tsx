import { Outlet } from 'react-router';
import { Logo } from '~/components/logo';
import { ThemeToggle } from '~/components/theme-toggle';

// Framework-required default export: the frame around sign-in, sign-up and the link pages.
export default function AuthLayout() {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between px-6 py-5">
        <Logo />
        <ThemeToggle />
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pt-6 pb-16 sm:pt-16">
        <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
