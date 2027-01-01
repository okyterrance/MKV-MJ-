const ORIGIN = 'https://mkv-mj-league-380215696575.asia-south1.run.app';

export default {
  async fetch(request) {
    const incomingUrl = new URL(request.url);

    // Canonicalize www.mkvillage.com -> https://mkvillage.com so PIN cookies stay unified
    if (incomingUrl.hostname === 'www.mkvillage.com') {
      incomingUrl.hostname = 'mkvillage.com';
      incomingUrl.protocol = 'https:';
      return Response.redirect(incomingUrl.toString(), 301);
    }

    const targetUrl = new URL(ORIGIN);
    targetUrl.pathname = incomingUrl.pathname;
    targetUrl.search = incomingUrl.search;

    const headers = new Headers(request.headers);
    headers.set('Host', targetUrl.host);
    headers.set('X-Forwarded-Host', incomingUrl.host);
    headers.set('X-Forwarded-Proto', 'https');

    const upstreamRes = await fetch(targetUrl.toString(), {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: upstreamRes.headers,
    });
  },
};
