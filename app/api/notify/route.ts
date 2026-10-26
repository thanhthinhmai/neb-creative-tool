import { NextResponse } from 'next/server';
import { publicSettings, saveSettings, sendTest } from '@/lib/notify';

/**
 * Notices outside the app (lib/notify). The bot token and webhook URL never
 * come back in full.
 *
 *   GET                       settings (masked), the last notice sent, the last error
 *   POST { action: 'save', telegramToken?, telegramChatId?, webhookUrl?, clearTelegram?, clearWebhook?, kinds? }
 *                             empty secret fields keep what is saved
 *   POST { action: 'test' }   send a test notice now
 */

export async function GET() {
  return NextResponse.json(publicSettings());
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'test') {
      const result = await sendTest();
      return NextResponse.json({ ...publicSettings(), result }, { status: result.ok ? 200 : 400 });
    }
    if (body?.action === 'save') {
      saveSettings({
        telegramToken: typeof body.telegramToken === 'string' ? body.telegramToken : undefined,
        telegramChatId: typeof body.telegramChatId === 'string' ? body.telegramChatId : undefined,
        webhookUrl: typeof body.webhookUrl === 'string' ? body.webhookUrl : undefined,
        clearTelegram: body.clearTelegram === true,
        clearWebhook: body.clearWebhook === true,
        kinds: body.kinds && typeof body.kinds === 'object' ? body.kinds : undefined,
      });
      return NextResponse.json(publicSettings());
    }
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
