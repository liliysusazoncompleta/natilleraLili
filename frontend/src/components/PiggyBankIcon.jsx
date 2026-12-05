import { Box } from "@mui/material";

export default function PiggyBankIcon({ sx }) {
  return (
    <Box component="svg" viewBox="0 0 64 64" sx={sx} role="img" aria-label="Alcancía navideña">
      <path d="M16 22c3-7 9-11 17-11 11 0 20 7 20 17v1c4 1 7 4 7 8 0 3-2 5-5 6l-5 1c-2 7-8 11-16 11H24c-8 0-14-5-16-12H5c-3 0-5-2-5-5v-5c0-3 2-5 5-5h4c1-2 4-5 7-6Z" fill="#D4A72C" />
      <path d="M22 13c3-6 9-9 16-7l3 5c-7-1-13 2-17 7Z" fill="#12372A" />
      <path d="M33 6c8 0 14 4 16 10l-9-3-7-7Z" fill="#C84C3C" />
      <path d="M31 7h20l-2 7H30l1-7Z" fill="#F8F7F2" />
      <circle cx="45" cy="29" r="2.5" fill="#12372A" />
      <path d="M24 47c4 3 10 3 14 0v8H24v-8Z" fill="#12372A" />
      <rect x="15" y="29" width="7" height="13" rx="3" fill="#12372A" />
      <circle cx="34" cy="19" r="4" fill="#F8F7F2" stroke="#12372A" strokeWidth="2" />
      <path d="M34 15v8M30 19h8" stroke="#D4A72C" strokeWidth="2" strokeLinecap="round" />
    </Box>
  );
}
