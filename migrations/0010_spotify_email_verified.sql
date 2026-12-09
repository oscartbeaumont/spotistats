-- Spotify's /me has no email_verified field, but an active Spotify account
-- always has a confirmed address: sign-up verifies the email before the
-- account works. Identities linked before the mapping inferred that were
-- stored as unverified, so every Spotify address we hold is marked verified.
update identities
set email_verified = 1
where service = 'spotify'
  and email is not null
  and trim(email) <> '';

-- A contact address one of those Spotify identities now vouches for becomes
-- verified. Only the flag is recomputed: the address the person chose or was
-- defaulted to is never changed here, and a non-matching address is left as
-- it was. The comparison trims and ignores case, matching 0009's rule.
update profiles
set contact_email_verified = 1
where contact_email is not null
  and trim(contact_email) <> ''
  and exists (
    select 1
    from identities i
    where i.account_id = profiles.account_id
      and i.service = 'spotify'
      and i.email is not null
      and trim(i.email) <> ''
      and lower(trim(i.email)) = lower(trim(profiles.contact_email))
  );
