"""Create or reset the studio administrator account with a prompted password."""
from getpass import getpass
from server import db_conn, hash_password, now_iso

email = input("Admin email: ").strip().lower()
if not email or "@" not in email:
    raise SystemExit("Enter a valid administrator email address.")

password = getpass("New password (minimum 12 characters): ")
confirm = getpass("Confirm new password: ")
if len(password) < 12:
    raise SystemExit("Password must be at least 12 characters.")
if password != confirm:
    raise SystemExit("Passwords do not match.")

con = db_conn()
try:
    con.execute(
        """INSERT INTO admin_users(email, password_hash, display_name, created_at)
           VALUES (?, ?, 'Studio Admin', ?)
           ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash""",
        (email, hash_password(password), now_iso()),
    )
    con.commit()
finally:
    con.close()
print(f"Administrator account created or updated for {email}.")
