-- One database and one login per service. A login owns its own database only.
-- Demo values (dev-only-...). Runs once, when the postgres volume is first created.

CREATE ROLE registration LOGIN PASSWORD 'dev-only-registration';
CREATE DATABASE registration OWNER registration;
REVOKE ALL ON DATABASE registration FROM PUBLIC;
GRANT ALL ON DATABASE registration TO registration;

CREATE ROLE payments LOGIN PASSWORD 'dev-only-payments';
CREATE DATABASE payments OWNER payments;
REVOKE ALL ON DATABASE payments FROM PUBLIC;
GRANT ALL ON DATABASE payments TO payments;

CREATE ROLE allocation LOGIN PASSWORD 'dev-only-allocation';
CREATE DATABASE allocation OWNER allocation;
REVOKE ALL ON DATABASE allocation FROM PUBLIC;
GRANT ALL ON DATABASE allocation TO allocation;

CREATE ROLE admitcard LOGIN PASSWORD 'dev-only-admitcard';
CREATE DATABASE admitcard OWNER admitcard;
REVOKE ALL ON DATABASE admitcard FROM PUBLIC;
GRANT ALL ON DATABASE admitcard TO admitcard;

CREATE ROLE scanning LOGIN PASSWORD 'dev-only-scanning';
CREATE DATABASE scanning OWNER scanning;
REVOKE ALL ON DATABASE scanning FROM PUBLIC;
GRANT ALL ON DATABASE scanning TO scanning;

CREATE ROLE scoring LOGIN PASSWORD 'dev-only-scoring';
CREATE DATABASE scoring OWNER scoring;
REVOKE ALL ON DATABASE scoring FROM PUBLIC;
GRANT ALL ON DATABASE scoring TO scoring;

CREATE ROLE lookup LOGIN PASSWORD 'dev-only-lookup';
CREATE DATABASE lookup OWNER lookup;
REVOKE ALL ON DATABASE lookup FROM PUBLIC;
GRANT ALL ON DATABASE lookup TO lookup;

CREATE ROLE notifications LOGIN PASSWORD 'dev-only-notifications';
CREATE DATABASE notifications OWNER notifications;
REVOKE ALL ON DATABASE notifications FROM PUBLIC;
GRANT ALL ON DATABASE notifications TO notifications;
