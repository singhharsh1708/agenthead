# Checkout incident background

The gateway accepts checkout requests and forwards work to checkout-worker.
Each worker borrows one database connection for the duration of an order write.
The deployment on 18 November lowered the connection pool from eight to two.

During the observation window all requests eventually completed, but queued
workers increased gateway latency. The two logs share request IDs so an operator
can correlate gateway duration with worker queue depth and retry attempts.
The fixture contains ten minutes of traffic from each service.

The incident summary in input.txt is the approved handoff. The benchmark task
copies that summary verbatim; the larger files model context that an agent may
inspect while checking the handoff. Expected answers live outside the fixture.

A rollback restores the previous pool size. Exponential retry backoff remains
enabled to avoid synchronized retry bursts. After rollout, observe queue depth
and gateway latency before closing the incident.
