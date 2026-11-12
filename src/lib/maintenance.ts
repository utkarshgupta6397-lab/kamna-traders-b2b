import fs from 'fs';
import path from 'path';
import { prisma } from '@/lib/db';

const VPS_MAINT_DIR = '/var/www/kamna-maintenance';
const VPS_FLAG_PATH = path.join(VPS_MAINT_DIR, 'maintenance.flag');

export function getMaintenanceFlagPath(): string {
  if (process.env.MAINTENANCE_FLAG_PATH) {
    return process.env.MAINTENANCE_FLAG_PATH;
  }
  try {
    if (fs.existsSync(VPS_MAINT_DIR)) {
      return VPS_FLAG_PATH;
    }
  } catch {
    // Ignore permissions/access errors and fall back to local
  }
  return path.join(process.cwd(), '.maintenance-data', 'maintenance.flag');
}

export function getMaintenanceStatus(): { active: boolean; timestamp: string | null } {
  try {
    // Check VPS path first if it exists
    if (fs.existsSync(VPS_FLAG_PATH)) {
      const content = fs.readFileSync(VPS_FLAG_PATH, 'utf-8').trim();
      return { active: true, timestamp: content || null };
    }
  } catch {
    // Fall back to local check
  }

  try {
    const localFlag = path.join(process.cwd(), '.maintenance-data', 'maintenance.flag');
    if (fs.existsSync(localFlag)) {
      const content = fs.readFileSync(localFlag, 'utf-8').trim();
      return { active: true, timestamp: content || null };
    }
  } catch {
    // Ignore
  }

  return { active: false, timestamp: null };
}

export async function setMaintenanceMode(
  enable: boolean,
  operator: { id: string; name?: string; role: string; ipAddress?: string }
): Promise<{ success: boolean; active: boolean; timestamp: string | null }> {
  const currentStatus = getMaintenanceStatus();
  const flagPath = getMaintenanceFlagPath();
  const flagDir = path.dirname(flagPath);

  if (enable) {
    if (!fs.existsSync(flagDir)) {
      fs.mkdirSync(flagDir, { recursive: true });
    }
    const timestamp = new Date().toISOString();
    const tmpPath = `${flagPath}.tmp.${Date.now()}`;
    fs.writeFileSync(tmpPath, timestamp, 'utf-8');
    fs.renameSync(tmpPath, flagPath);

    // Audit log
    try {
      await prisma.auditLog.create({
        data: {
          userId: operator.id,
          action: 'MAINTENANCE_MODE_ENABLED',
          details: JSON.stringify({
            operator: operator.name || operator.id,
            role: operator.role,
            previousState: currentStatus.active ? 'ON' : 'OFF',
            newState: 'ON',
            flagPath,
            ipAddress: operator.ipAddress || 'unknown',
            timestamp,
          }),
        },
      });
    } catch (auditErr) {
      console.error('[Maintenance] Audit log failed:', auditErr);
    }

    return { success: true, active: true, timestamp };
  } else {
    // Disable: Remove flag file from both potential locations to guarantee clean state
    try {
      if (fs.existsSync(flagPath)) {
        fs.unlinkSync(flagPath);
      }
    } catch (err) {
      console.error('[Maintenance] Failed to unlink primary flag:', err);
    }

    try {
      const localFlag = path.join(process.cwd(), '.maintenance-data', 'maintenance.flag');
      if (fs.existsSync(localFlag) && localFlag !== flagPath) {
        fs.unlinkSync(localFlag);
      }
    } catch {
      // Ignore
    }

    // Audit log
    try {
      await prisma.auditLog.create({
        data: {
          userId: operator.id,
          action: 'MAINTENANCE_MODE_DISABLED',
          details: JSON.stringify({
            operator: operator.name || operator.id,
            role: operator.role,
            previousState: currentStatus.active ? 'ON' : 'OFF',
            newState: 'OFF',
            flagPath,
            ipAddress: operator.ipAddress || 'unknown',
            timestamp: new Date().toISOString(),
          }),
        },
      });
    } catch (auditErr) {
      console.error('[Maintenance] Audit log failed:', auditErr);
    }

    return { success: true, active: false, timestamp: null };
  }
}
