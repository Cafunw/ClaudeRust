// What a remote MCP server that uses OAuth offers on the Plugins page: Sign in (or Reconnect, its sign-in expired)
// and Sign out. Signing in opens the system browser.

/** What server `s` (an mcp_status entry) offers: 'sign_in', 'sign_out'. */
export function oauthActions(s) {
  if (s.transport !== 'http') return [];
  return [s.status === 'needs_auth' && 'sign_in', s.signed_in && 'sign_out'].filter(Boolean);
}
