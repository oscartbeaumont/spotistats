-- Settings gets a marketing preference: occasional product updates and
-- listening recaps. It is on by default so an existing account keeps the
-- choice it was implicitly given, and the switch in Settings turns it off.

alter table profiles
  add column marketing_emails integer not null default 1;
