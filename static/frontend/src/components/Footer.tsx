const Footer = () => {
  return (
    <footer className="mt-12 border-t border-border">
      <div className="flex flex-col items-center justify-between gap-2 px-4 py-5 text-xs text-muted-foreground sm:flex-row md:px-6">
        <p>
          Crafted by{" "}
          <a
            href="https://github.com/tacheraSasi"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline-offset-4 transition-colors duration-150 hover:text-primary hover:underline"
          >
            Tachera Sasi
          </a>
        </p>
        <p className="font-mono text-2xs">beamdrop · self-hosted file server</p>
      </div>
    </footer>
  );
};

export default Footer;
