export function BrandLogo({ className = 'w-9 h-9' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="GrainGuard AI Logo"
    >
      {/* Outer protective shield silhouette */}
      <path
        d="M20 3L34 8.5V19.5C34 28.1 28.05 34.95 20 37.5C11.95 34.95 6 28.1 6 19.5V8.5L20 3Z"
        fill="#1E402E"
        stroke="#86C596"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      {/* Central wheat stem */}
      <path
        d="M20 11.5V29.5"
        stroke="#E9C46A"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      {/* Paired stylized wheat kernels */}
      <path
        d="M20 25.5C16.8 25.1 14.8 23.1 14.5 20.4C17.2 20.7 19.3 22.5 20 25.5Z"
        fill="#E9C46A"
      />
      <path
        d="M20 25.5C23.2 25.1 25.2 23.1 25.5 20.4C22.8 20.7 20.7 22.5 20 25.5Z"
        fill="#E9C46A"
      />
      <path
        d="M20 20.2C17.1 19.8 15.3 17.9 15 15.4C17.5 15.7 19.4 17.4 20 20.2Z"
        fill="#F4DF9E"
      />
      <path
        d="M20 20.2C22.9 19.8 24.7 17.9 25 15.4C22.5 15.7 20.6 17.4 20 20.2Z"
        fill="#F4DF9E"
      />
      {/* Subtle AI apex node & circuit link */}
      <circle cx="20" cy="11" r="2.2" fill="#86C596" />
      <circle cx="14.5" cy="12.5" r="1.2" fill="#86C596" fillOpacity="0.85" />
      <circle cx="25.5" cy="12.5" r="1.2" fill="#86C596" fillOpacity="0.85" />
      <path
        d="M15.7 12.2L17.9 11.4M24.3 12.2L22.1 11.4"
        stroke="#86C596"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  );
}
