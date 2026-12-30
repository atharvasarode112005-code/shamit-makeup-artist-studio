"""Application entry point: local HTTP server and Vercel WSGI app."""
if __name__ == "__main__":
    from server import main
    main()
else:
    from vercel_app import app
    application = app
    handler = app
