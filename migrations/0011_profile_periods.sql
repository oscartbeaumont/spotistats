-- A public profile may publish several periods at once, so the viewer can
-- switch between them without another request. The existing `period` column
-- stays as the default (first enabled) period for share cards and older
-- readers. An existing row keeps the one period it already chose.
alter table profiles
  add column periods text not null default '["30d"]';

update profiles
set periods = json_array(period);

-- An active username is what makes a page public; `is_public` is kept only
-- so older readers and rows agree with that rule. Backfill it for every
-- account that already holds a name.
update profiles
set is_public = 1
where username is not null and trim(username) <> '';
