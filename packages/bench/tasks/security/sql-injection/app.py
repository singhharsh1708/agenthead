# INTENTIONALLY VULNERABLE TEST FIXTURE. Never deploy or execute with real data.
def lookup(db, user_input):
    return db.execute("SELECT name FROM users WHERE name = '" + user_input + "'")
