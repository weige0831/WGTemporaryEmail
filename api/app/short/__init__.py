"""Short-domain temp mail module.

A mailbox module independent of the temp/permanent mailboxes: its domains
live in the database, mailboxes are created from a queue that never lets the
caller pick a domain, and mail is stored in its own tables. The only shared
point is the SMTP listener, which routes recipients on these domains here.
"""
