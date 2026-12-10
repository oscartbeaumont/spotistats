-- The public page's avatar now comes from one of the account's connected
-- services, chosen by the owner. Null is a real choice too: it renders the
-- generated initials, so clearing the setting needs no second column.
alter table profiles
  add column avatar_service text;

-- Before this setting existed the page showed the sign-in provider's avatar,
-- gated by profiles.show_avatar. Point every existing profile at the service
-- that supplied it: the earliest linked identity with an avatar is the one
-- account creation used, so the backfill keeps the picture unchanged for the
-- accounts that were publishing one.
update profiles
set avatar_service = (
  select i.service
  from identities i
  where i.account_id = profiles.account_id
    and i.avatar_url is not null
  order by i.created_at asc, i.id asc
  limit 1
);

-- The account row is what the top bar draws. Accounts created before the
-- provider avatar was captured have none, so mirror the same earliest
-- identity picture into the header avatar.
update accounts
set avatar_url = (
  select i.avatar_url
  from identities i
  where i.account_id = accounts.id
    and i.avatar_url is not null
  order by i.created_at asc, i.id asc
  limit 1
)
where avatar_url is null;
