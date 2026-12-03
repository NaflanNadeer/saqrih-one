-- M10.1: real services can be down for a while. 12 attempts with the existing backoff is about 3 hours (5 was under 3 minutes).
alter table job alter column max_attempts set default 12;
