-- The contact address is required, so every account should have one from the
-- moment it is created. Existing profiles take the best address from a linked
-- identity: Spotify first, then Apple, YouTube, then anything else. A provider
-- with no email (Last.fm, or Spotify accounts that hide it) contributes
-- nothing, and an empty or whitespace-only address is never chosen.
update profiles
set contact_email = (
  select trim(i.email)
  from identities i
  where i.account_id = profiles.account_id
    and i.email is not null
    and trim(i.email) <> ''
  order by
    case i.service
      when 'spotify' then 0
      when 'apple-music' then 1
      when 'youtube-music' then 2
      else 3
    end,
    i.created_at,
    i.id
  limit 1
)
where (contact_email is null or trim(contact_email) = '')
  and exists (
    select 1
    from identities i
    where i.account_id = profiles.account_id
      and i.email is not null
      and trim(i.email) <> ''
  );

-- The address is only verified when a linked identity vouched for that same
-- address; on a match from more than one provider, the strongest wins.
update profiles
set contact_email_verified = coalesce((
  select max(i.email_verified)
  from identities i
  where i.account_id = profiles.account_id
    and i.email is not null
    and lower(trim(i.email)) = lower(trim(profiles.contact_email))
), 0)
where contact_email is not null
  and trim(contact_email) <> '';
