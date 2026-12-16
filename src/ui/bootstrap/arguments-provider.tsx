import React, { useState, createContext, useEffect, useCallback } from 'react';
import type { ReactNode } from 'react';
import { ArgumentName } from 'csdm/common/argument/argument-name';
import { Status } from 'csdm/common/types/status';
import { Loading } from './loading';

type Argument = {
  name: ArgumentName;
  value: string;
};

export const ArgumentsContext = createContext<{
  arguments: Argument[];
  clearArguments: () => void;
  setStartPath: (path: string) => void;
}>({
  arguments: [],
  setStartPath: () => {
    throw new Error('setStartPath not implemented');
  },
  clearArguments: () => {
    throw new Error('clearArguments not implemented');
  },
});

type Props = {
  children: ReactNode;
};

export function ArgumentsProvider({ children }: Props) {
  const [status, setStatus] = useState<Status>(Status.Loading);
  const [args, setArgs] = useState<Argument[]>([]);

  useEffect(() => {
    const getStartupArguments = async () => {
      const args = await window.csdm.getStartupArguments();
      setArgs(args);
      setStatus(Status.Success);
    };

    void getStartupArguments();
  }, []);

  const clearArguments = useCallback(() => {
    void window.csdm.clearStartupArguments();
    setArgs((current) => (current.length ? [] : current));
  }, []);

  const setStartPath = (value: string) => {
    setArgs((current) => [
      ...current.filter((arg) => arg.name !== ArgumentName.StartPath),
      { name: ArgumentName.StartPath, value },
    ]);
  };

  if (status === Status.Loading) {
    return <Loading />;
  }

  return (
    <ArgumentsContext.Provider
      value={{
        arguments: args,
        clearArguments,
        setStartPath,
      }}
    >
      {children}
    </ArgumentsContext.Provider>
  );
}
