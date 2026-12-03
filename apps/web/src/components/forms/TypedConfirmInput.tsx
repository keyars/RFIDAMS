import { TextField } from './TextField';

interface TypedConfirmInputProps {
  expectedCode: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
}

export function TypedConfirmInput({
  expectedCode,
  value,
  onChange,
  label,
}: TypedConfirmInputProps) {
  return (
    <TextField
      label={label ?? `Type the location code ${expectedCode} to confirm`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={expectedCode}
      autoComplete="off"
      mono
    />
  );
}
