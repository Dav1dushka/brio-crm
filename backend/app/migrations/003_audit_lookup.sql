-- The audit log names a deleted record from its own "created" or "deleted" entry; this finds those quickly.
CREATE INDEX audit_log_entity ON audit_log (entity_id, id DESC);
