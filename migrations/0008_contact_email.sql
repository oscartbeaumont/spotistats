-- A provider email can be verified upstream (Apple's id_token, Google's
-- userinfo) or not (Spotify and SoundCloud expose no verification signal), so
-- the flag is stored next to the address rather than guessed when read.
alter table identities
  add column email_verified integer not null default 0;

-- The address the person wants us to use. The verified flag is recomputed on
-- every write from the account's linked identities, never sent by the client.
alter table profiles
  add column contact_email text;

alter table profiles
  add column contact_email_verified integer not null default 0;
