import { NextResponse } from 'next/server';
import { getSession, createSession } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { validateOrigin } from '@/lib/csrf';
import { checkRateLimit } from '@/lib/rate-limit';
import { getMaintenanceStatus, setMaintenanceMode } from '@/lib/maintenance';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const ip = request.headers.get('x-forwarded-for') || '127.0.0.1';
  if (!checkRateLimit(`maint_get_${ip}`, 60, 60 * 1000)) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }

  const status = getMaintenanceStatus();
  const session = await getSession();
  const isAdmin = session?.role === 'ADMIN';

  return NextResponse.json(
    {
      active: status.active,
      timestamp: status.timestamp,
      authenticated: isAdmin,
      user: isAdmin ? { name: session.name, role: session.role } : null,
    },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    }
  );
}

export async function POST(request: Request) {
  // 1. CSRF validation
  if (!validateOrigin(request)) {
    return NextResponse.json({ error: 'Cross-site requests are not allowed.' }, { status: 403 });
  }

  const ip = request.headers.get('x-forwarded-for') || '127.0.0.1';

  try {
    const body = await request.json();
    const { action } = body;

    // 2. Action: In-page Staff Authentication
    if (action === 'LOGIN') {
      if (!checkRateLimit(`maint_auth_${ip}`, 5, 15 * 60 * 1000)) {
        return NextResponse.json(
          { error: 'Too many login attempts. Please wait 15 minutes before retrying.' },
          { status: 429 }
        );
      }

      const { mobile, pin } = body;
      if (!mobile || !pin) {
        return NextResponse.json({ error: 'Mobile and PIN are required.' }, { status: 400 });
      }

      const user = await prisma.user.findUnique({ where: { mobile } });
      if (!user || !user.active) {
        return NextResponse.json({ error: 'Account not found or inactive.' }, { status: 404 });
      }

      if (user.pin !== pin) {
        return NextResponse.json({ error: 'Incorrect PIN.' }, { status: 401 });
      }

      if (user.role !== 'ADMIN') {
        return NextResponse.json(
          { error: 'Access denied. Administrator privileges required to manage maintenance mode.' },
          { status: 403 }
        );
      }

      const userAgent = request.headers.get('user-agent');
      await createSession({
        userId: user.id,
        role: user.role,
        deviceType: 'DESKTOP',
        userAgent,
        ipAddress: ip,
      });

      return NextResponse.json({
        success: true,
        user: { name: user.name, role: user.role },
      });
    }

    // 3. Action: State Change (ENABLE / DISABLE)
    if (action === 'ENABLE' || action === 'DISABLE') {
      const session = await getSession();
      if (!session || session.role !== 'ADMIN') {
        return NextResponse.json(
          { error: 'Unauthorized. Administrator credentials required.' },
          { status: 403 }
        );
      }

      const isEnable = action === 'ENABLE';
      const result = await setMaintenanceMode(isEnable, {
        id: session.userId,
        name: session.name,
        role: session.role,
        ipAddress: ip,
      });

      return NextResponse.json({
        success: true,
        active: result.active,
        timestamp: result.timestamp,
      });
    }

    return NextResponse.json({ error: 'Invalid action.' }, { status: 400 });
  } catch (error: any) {
    console.error('[Maintenance Control API Error]:', error);
    return NextResponse.json(
      { error: error.message || 'Operation failed.' },
      { status: 500 }
    );
  }
}
