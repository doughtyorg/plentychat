# Build an AI Agent action

A workspace owner can connect an API from **AI Agent → Actions**. The API remains responsible for checking who owns each record, enforcing business rules and returning a clear result.

## Connect a lookup

1. Choose **Create Custom HTTP Action**. Give the action a short name like `lookup_booking`. In **When to use**, explain when to call it, what to check first, what counts as success and what to say for each failure. The agent reads this text with the action on every turn, like Chatbase's field of the same name. Importing a Chatbase action copies its `whenToUse` here.
2. Choose GET and enter your endpoint, for example `https://api.example.com/bookings/{{booking_number}}`. Use **Add input** to define `booking_number` as required text. An optional list of choices, one per line, restricts a text field to those values. Use **Edit JSON** to work directly with the schema.
3. Choose authentication. Use the encrypted secret field for a bearer token, a named API key header or Basic authentication. The server needs a persistent `SUPPORT_AI_SECRET_KEY`. Leave stored secrets blank when editing to retain them. Enter them again when changing hosts. Keep credentials out of descriptions, templates, sample inputs and import files.
4. For customer data, select **Verified Messenger user ID**. Add `{"customer":"{{user_id}}"}` to the query parameters. The server supplies the customer's verified external ID. For APIs that verify a signature, choose **Verified user ID and signature**, enter a separate signing secret, and include `{{user_hash}}` in the request. It is the lowercase hexadecimal HMAC-SHA256 of the external ID.
5. Save with **Enabled for AI Agent** off. Preview the request with sample values. Use the optional response path to return only the part of the response that the model needs. An omitted optional input removes a query parameter or JSON property whose entire value is that placeholder.
6. Review the destination and enable the action. For signed-in customers, your backend must exchange the workspace Messenger key and the canonical `user_id` at `POST /messenger/identity` and boot the widget with the resulting `messenger_token`. A typed ID, an email or an event token cannot substitute for that session.

## Require a lookup and customer approval

For a change like `POST https://api.example.com/bookings/{{booking_id}}/reschedule`, choose the same identity policy. Define required inputs for the booking ID and time. A nested JSON body can look like `{"booking":{"time":"{{time}}"}}`.

Under **Required lookups**, select `lookup_booking`, enter `booking_id` as the required input and `data.id` as the result path. Paths start at the response after any response extraction. Use the optional filter `{"resource":"bookings"}` if the lookup has a resource input and serves multiple record types. Rules for the same input are alternatives. Each distinct bound input must match a successful GET in this turn. Tell the agent to repeat the lookup after gathering any missing details.

Leave customer confirmation on for changes. Describe the effect and any fixed values in the confirmation text. Messenger displays the action label and submitted inputs, which become part of the conversation. Keep sensitive credentials out of those inputs. The customer must reply with the displayed confirmation code as the next message within ten minutes. Another reply, an edited action or a server restart invalidates the review. Pending reviews live in one server process. A deployment with multiple processes needs session affinity or shared pending storage.

Protected actions use **Preview** with sample identity values and no network request. An ordinary **Run test** sends an actual request. Test changes against a sandbox API with a signed-in test customer before using production. A confirmation can be used once. If the connection fails after sending, check the external record before requesting a new review.

## Transfer credentials without a plaintext file

Under **Import JSON → Transfer encrypted credentials**, choose **Generate public import key**. From trusted server tooling, call `sealActionCredentials(publicKey, bundle, credentials)` in `ai-action-credentials.mjs`. Pass the original JSON bundle and a separate object keyed by action name, with `authSecret` and `signingSecret` loaded from your secret manager. Save only the returned sealed bundle. Keep the private values out of command arguments, logs, and source control.

The public key is valid for one import by the same owner in the same workspace within 15 minutes. Generating a new key or restarting the process invalidates the old key. Import the file unchanged. PlentyChat checks the whole action definition before decrypting and saving credentials. The actions still start disabled.
