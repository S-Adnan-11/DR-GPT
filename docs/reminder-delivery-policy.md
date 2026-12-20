# Reminder delivery intent

Optional `deliveryPolicy` records a user-confirmed alert window: `{ version: 1, maxLatenessMinutes: 15 | 30 | 60, confirmed: true, source: 'user' }`. It controls notification lateness only. It never changes medicine instructions or supplies missed-dose advice. Earlier schema-one records remain readable without receiving an inferred window.

`intentVersion` changes on an explicit reminder edit, cancellation or linked-record invalidation. Internal platform status acknowledgements change the existing `revision` used for compare-and-set writes, without creating a new user intent. A later explicit confirmation can create a new intent; clock rollback cannot revive an expired one.

The timing projection returns waiting, due, expired, cancellation or review states. The delivery window includes its start and excludes its expiry. This projection does not inspect the OS, register an alarm or prove delivery. The optional native occurrence journal and delivery bridge are separate capabilities.

The legacy scheduling interface cannot enforce occurrence generations or expiry windows. It removes any known incompatible legacy request before leaving a windowed plan unavailable. Failed cleanup retains the possible device identity for another reconciliation; it does not mark the desired replacement intent cancelled or claim that the device removed the request.

Native scheduling stays disabled until the corresponding journal, permission, delivery and restart paths are implemented and qualified. User-reported taken/skipped events remain independent of every notification state.
