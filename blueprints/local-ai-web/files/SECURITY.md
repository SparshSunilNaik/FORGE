# Security

**Who can use it.** The application listens on this computer only. The link in the terminal carries a
key that is kept in `data/access.key`, readable by your user account alone. Without the key, other
people on this computer and other websites get nothing. To revoke all access, stop the application,
delete that file, and start again.

**Where messages go.** To the configured model endpoint and nowhere else. The application does not
switch to another provider when the configured one fails. An endpoint on another computer is refused
unless `models.allowRemote` is true, and then has to use HTTPS.

**What is stored.** Conversations are in `data/app.db` without encryption. Use disk encryption if
others can reach your disk. Logs do not contain messages.

**What the model can do.** Produce text. It has no tools. The page shows answers as plain text, so
they cannot run code in your browser.

**Known limit.** Browsers share cookies between all ports of `127.0.0.1`. Another web server that you
run on this computer could receive this application's cookie. Do not run untrusted local servers.
