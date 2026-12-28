# Dedicated operator logins are confined to their own database. The password
# travels on stdin and never appears in a process argument or in the SQL file.
for name in ordering inventory payment; do
  openssl rand -hex 32 > "$LAB_DIR/checks/$name.replay"
  lab exec -T -u postgres db sh -ec '
    read -r password
    export password
    exec psql -X -v ON_ERROR_STOP=1 -U postgres -d "$1" -v role="${1}_replay" -v db="$1" <<"SQL"
\getenv secret password
CREATE ROLE :"role" LOGIN PASSWORD :'\''secret'\'' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 2;
GRANT CONNECT ON DATABASE :"db" TO :"role";
ALTER ROLE :"role" SET statement_timeout = 3000;
ALTER ROLE :"role" SET lock_timeout = 500;
SQL
  ' sh "$name" < "$LAB_DIR/checks/$name.replay"
done
apply_migration ordering 005 packages/service-io/migrations/001-{start,finish}.sql
apply_migration inventory 004 packages/service-io/migrations/001-{start,finish}.sql
apply_migration payment 003 packages/service-io/migrations/001-{start,finish}.sql
