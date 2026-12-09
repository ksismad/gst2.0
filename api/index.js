/**
 * Vercel Node function entry.
 *
 * The import is dynamic so a module-load failure returns a readable JSON
 * error instead of an opaque FUNCTION_INVOCATION_FAILED page. The literal
 * specifier is still traced by Vercel's file bundler.
 */

export default async function handler(request, response) {
  try {
    const { dispatch } = await import('../src/server.js');
    await dispatch(request, response);
  } catch (error) {
    const payload = {
      error: {
        code: 'BOOT_FAILED',
        name: error?.name ?? 'Error',
        message: error?.message ?? String(error),
      },
    };
    if (process.env.GST_DEBUG === '1') payload.error.stack = error?.stack ?? null;
    if (!response.headersSent) {
      response.statusCode = 500;
      response.setHeader('content-type', 'application/json; charset=utf-8');
    }
    response.end(JSON.stringify(payload));
  }
}
