-- One allocation run at a time (audit B1, J3): every queued or running run indexes the same constant
-- key, so a second one is refused by the database however many API or worker copies race.
CREATE UNIQUE INDEX "uq_runs_one_active" ON "runs" ((true)) WHERE status in ('queued', 'running');
