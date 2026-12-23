# Security

- The service listens on this computer only. To open it to a network, set `http.host` and list the
  names clients use in `http.allowedHosts`. Put a TLS proxy in front of it.
- Requests with an unknown `Host`, and changes requested by another website, are refused.
- Every route declares its access. The routes here are public because they reveal nothing private.
  Add accounts with `forge add auth` before you add routes that do.
- Logs hide common kinds of secrets. That is a safety net, so do not log secrets on purpose.
- Settings hold references to secrets, such as `env:API_KEY`, and never the secrets themselves.
