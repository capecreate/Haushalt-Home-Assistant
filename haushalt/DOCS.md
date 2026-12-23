# Configure Haushalt

Enter the two distinct Home Assistant user IDs in `andi_user_id` and `elli_user_id`. Use the IDs of the user accounts, not the IDs of person entities. Find them in the [Home Assistant users page](/config/users) by opening each account. Set `andi_label` and `elli_label` to the names you want to display. Save and restart the app, then open its web interface or enable **Show in sidebar**.

The app starts with an empty household and stores its database under `/data`. Include the app in Home Assistant backups. Calendar and task reminder preferences are stored per account. Mobile push is optional.

## Mobile push reminders

In the app configuration, set `andi_push_webhook_url` and/or `elli_push_webhook_url` to the corresponding complete internal Home Assistant webhook URLs. Use separate local-only POST webhooks whose automations each notify only their assigned iPhone. Treat the URLs as credentials. Save and restart Haushalt.

Log in with each configured account and select **Heute → Handy-Push → Test-Push an mein iPhone**. Confirm reception on that iPhone. The app shows the last recorded attempt for the current account. A successful response only indicates acceptance by Home Assistant.

Set personal reminders in tasks and calendar events. All-day event offsets count back from 09:00 Vienna time. An overdue reminder can be sent up to 10 minutes late. A delivery attempt is recorded before sending, so a failed or uncertain attempt is not retried.
## Diagnosing failed requests

The app log records failed server requests with a UTC timestamp, request ID, operation area, HTTP method and status, elapsed time, and a reason code for common save failures. Match the error ID shown in the app to the request ID in the log. A connection failure before the request reaches the server may only appear in the browser console.
