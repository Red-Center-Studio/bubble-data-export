# Security

Report a vulnerability by email to hello@redcenterstudio.com. Please do not open a public issue for it, and do not include real tokens or customer data in the report.

What matters most here:

- API tokens are read only from environment variables and must never be printed, logged or sent anywhere except to the Bubble app or Cloudflare API they belong to.
- `load --d1` must change nothing without `--apply`.
- The tool must never issue `DROP` or `DELETE`.

A report about any of these is welcome.
