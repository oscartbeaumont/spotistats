-- The avatar is always shown now: profiles.avatar_service picks the connected
-- service, and null falls back to generated initials. The old gate has no
-- reader left once the code above is deployed, so it can be dropped. Applying
-- this before the deploy would break the running build, which still selects it.
alter table profiles
  drop column show_avatar;
