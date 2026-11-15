/**
 * The page address an outbound event may carry: scheme, host and path only.
 *
 * A landing page URL arrives exactly as the browser had it, so it can hold a
 * query string (utm_campaign naming a treatment, fbclid, gclid, an email a
 * form echoed into the address) and a fragment. Meta receives this value as
 * `event_source_url` and has restricted health-associated datasets over URL
 * content after the domain. So everything after the path is dropped before
 * any destination sees it, as are credentials in the authority part, and
 * anything that is not http(s) is not sent at all.
 *
 * The stored lead keeps the full address the clinic saw; this only governs
 * what leaves. UTM values still travel as their own attribution fields to a
 * tagging container, where they are explicit and can be mapped or dropped.
 */
export function outboundPageUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  const address = url.origin + url.pathname
  return address.length <= 500 ? address : undefined
}
