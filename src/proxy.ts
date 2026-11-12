import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { decrypt } from '@/lib/jwt';
import fs from 'fs';
import path from 'path';

function checkMaintenanceMode(): boolean {
  if (process.env.MAINTENANCE_MODE === 'true') {
    return true;
  }
  try {
    const vpsFlag = '/var/www/kamna-maintenance/maintenance.flag';
    if (fs.existsSync(vpsFlag)) {
      return true;
    }
    const localFlag = path.join(process.cwd(), '.maintenance-data', 'maintenance.flag');
    if (fs.existsSync(localFlag)) {
      return true;
    }
  } catch {
    // Fall back to inactive if filesystem error occurs
  }
  return false;
}

/**
 * LIGHTWEIGHT MIDDLEWARE (Next.js 16 Proxy)
 * - Intercepts requests for Maintenance Mode when enabled.
 * - Decodes JWT and verifies roles when site is live.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 1. Maintenance Mode Interceptor
  if (checkMaintenanceMode()) {
    // Whitelisted assets and endpoints
    if (
      pathname === '/maintenance.html' ||
      pathname.startsWith('/_next') ||
      pathname === '/favicon.ico' ||
      pathname === '/logo.svg' ||
      pathname === '/api/health' ||
      pathname.startsWith('/api/cron') ||
      pathname.startsWith('/maintenance-control/kt-ops-7f9c2e84b1d6a503x8q4m2v9') ||
      pathname.startsWith('/api/maintenance-control/kt-ops-7f9c2e84b1d6a503x8q4m2v9')
    ) {
      return NextResponse.next();
    }

    // JSON response for API endpoints
    if (pathname.startsWith('/api')) {
      return NextResponse.json(
        {
          status: 'maintenance',
          error: 'Service Unavailable',
          message: 'Kamna Traders ERP is currently undergoing maintenance. Please check back shortly.',
          maintenance: true,
        },
        {
          status: 503,
          headers: {
            'Retry-After': '300',
            'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          },
        }
      );
    }

    // Rewrite page requests to maintenance.html with HTTP 503
    return NextResponse.rewrite(new URL('/maintenance.html', request.url), {
      status: 503,
      headers: {
        'Retry-After': '300',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    });
  }

  // 2. Normal ERP Route Protection (when Maintenance is OFF)
  const isAdminPath = pathname.startsWith('/admin');
  const isStaffPath = pathname.startsWith('/staff/dashboard');

  if (isAdminPath || isStaffPath) {
    const sessionCookie = request.cookies.get('session')?.value;

    if (!sessionCookie) {
      console.log(`[Middleware] No cookie for ${pathname}. Redirecting to /staff`);
      return NextResponse.redirect(new URL('/staff', request.url));
    }

    try {
      const session = await decrypt(sessionCookie);
      if (!session) {
        console.warn(`[Middleware] JWT decode failed for ${pathname}`);
        throw new Error('Invalid JWT');
      }

      if (isAdminPath && session.role !== 'ADMIN') {
        console.warn(`[Middleware] Role mismatch: ${session.role} tried to access ${pathname}. Redirecting to /staff/dashboard`);
        return NextResponse.redirect(new URL('/staff/dashboard', request.url));
      }

      console.log(`[Middleware] SUCCESS: ${session.role} decoded for ${pathname}`);
      return NextResponse.next();

    } catch (err) {
      console.error('[Middleware] Decode Error:', err);
      const loginUrl = new URL('/staff', request.url);
      const response = NextResponse.redirect(loginUrl);
      response.cookies.set('session', '', { expires: new Date(0) });
      return response;
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};

