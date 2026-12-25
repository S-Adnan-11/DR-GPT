# Temporary conversation scopes

General Ask and each care thread have separate memory-only conversations, drafts and explicitly selected context. Opening a thread never attaches its saved records to a request. Thread names and identifiers are local navigation metadata and are not added to model requests.

Switching scopes cancels pending work. A bound view handle uses an activation lease so a callback from an earlier visit cannot modify the scope after leaving and returning. The existing per-request generation and immutable context checks still apply inside each conversation.

Up to eight thread conversations can remain open alongside General Ask. Opening a ninth is refused before cancelling or discarding the active conversation. Close a temporary thread conversation explicitly to free a slot; saved care records remain intact. Start fresh clears only the active conversation. Removing a thread retires its temporary scope and truncates its navigation origin. Confirmed care-data clearing resets all temporary conversations.

Document-review and question-confirmation drafts use opaque session namespaces. Reset, close, removal and clear purge the matching draft namespace. Their deferred setters also check the captured activation lease. Question-confirmation drafts use a separate proposal identity rather than the proposal's text.

None of these temporary values is written to the care workspace, browser storage or a backend conversation store. Reloading the application starts fresh temporary conversations while separately saved records remain. Native process-death, Android Back and assistive-technology behavior require device verification.
