-- A sign-in (one device) keeps the same session id through every token rotation,
-- so a user can see their signed-in devices and sign the others out.
ALTER TABLE `refresh_tokens` ADD COLUMN `session_id` CHAR(36) NULL;

-- Tokens from before: each its own session (the live one carries on through its rotations).
UPDATE `refresh_tokens` SET `session_id` = UUID();

ALTER TABLE `refresh_tokens` MODIFY `session_id` CHAR(36) NOT NULL;

CREATE INDEX `refresh_tokens_session_id_idx` ON `refresh_tokens`(`session_id`);
