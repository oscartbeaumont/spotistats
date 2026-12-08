-- One account can hold only one active name.
--
-- The primary key keeps names unique; this partial index keeps accounts
-- unique. A rename swaps the two rows inside one transaction, so the database
-- never sees an account with two active names even for a moment.
create unique index idx_usernames_active_account
  on usernames(account_id)
  where status = 'active';
